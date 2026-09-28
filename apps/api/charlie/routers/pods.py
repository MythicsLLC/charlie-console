"""Pods: customers' Oracle HCM instances. Administrators register and change
them; an analyst sees the pods behind their workspaces plus any they were
allowed to load from."""

import ipaddress
import socket
from collections import Counter
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import quote, urlparse

import httpx2 as httpx
from fastapi import APIRouter, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import func, select

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.models import (
    Pod,
    PodStatus,
    PodTransformationFile,
    Role,
    UserLoadPod,
    Workspace,
    WorkspaceMember,
)
from charlie.models.base import utcnow
from charlie.schemas.core import FileSummary, PodIn, PodOut, PodPatch
from charlie.services import audit, files
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/pods", tags=["pods"])


def _out(pod: Pod, workspace_count: int, can_load: bool = True) -> PodOut:
    out = PodOut.model_validate(pod)
    out.workspace_count = workspace_count
    out.can_load = can_load
    file = pod.transformation_file
    if file is not None:
        out.transformation_file = FileSummary(
            file_name=file.file_name,
            size=file.size,
            uploaded_by=file.uploaded_by,
            uploaded_at=file.uploaded_at,
        )
    return out


def _counts(db: Db) -> Counter[int]:
    return count_by(db, select(Workspace.pod_id, func.count()).group_by(Workspace.pod_id))


def _visible_pod_ids(db: Db, account: Account) -> set[int] | None:
    """None means every pod."""
    if account.role is Role.admin:
        return None
    via_workspaces = (
        select(Workspace.pod_id).join(WorkspaceMember).where(WorkspaceMember.user_id == account.id)
    )
    loadable = select(UserLoadPod.pod_id).where(UserLoadPod.user_id == account.id)
    return set(db.scalars(via_workspaces)) | set(db.scalars(loadable))


def _get(db: Db, pod_id: int) -> Pod:
    pod = db.get(Pod, pod_id)
    if pod is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pod not found")
    return pod


def _snapshot(pod: Pod) -> dict[str, object]:
    return {
        "name": pod.name,
        "customer": pod.customer,
        "env": pod.env.value,
        "baseUrl": pod.base_url,
        "serviceAccount": pod.service_account,
    }


@router.get("")
def list_pods(db: Db, user: StaffUser) -> list[PodOut]:
    visible = _visible_pod_ids(db, user)
    query = select(Pod).order_by(Pod.id)
    if visible is not None:
        query = query.where(Pod.id.in_(visible))
    counts = _counts(db)
    loadable: set[int] | None = None
    if user.role is not Role.admin:
        loadable = set(db.scalars(select(UserLoadPod.pod_id).where(UserLoadPod.user_id == user.id)))
    return [
        _out(p, counts.get(p.id, 0), loadable is None or p.id in loadable)
        for p in db.scalars(query)
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_pod(body: PodIn, db: Db, user: AdminUser, request: Request) -> PodOut:
    if db.scalar(select(Pod).where(Pod.name == body.name)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"Pod {body.name} already exists")
    pod = Pod(
        name=body.name,
        customer=body.customer,
        env=body.env,
        base_url=body.base_url,
        service_account=body.service_account,
        created_by=user.id,
    )
    db.add(pod)
    db.flush()
    audit.record(db, user, "create", "pod", pod.id, after=_snapshot(pod), request=request)
    return _out(pod, 0)


@router.patch("/{pod_id}")
def update_pod(pod_id: int, body: PodPatch, db: Db, user: AdminUser, request: Request) -> PodOut:
    pod = _get(db, pod_id)
    before = _snapshot(pod)
    changes = body.model_dump(exclude_unset=True, by_alias=False)
    if "base_url" in changes and changes["base_url"] != pod.base_url:
        pod.status, pod.checked_at = PodStatus.not_tested, None
    for field, value in changes.items():
        setattr(pod, field, value)
    db.flush()
    audit.record(
        db, user, "update", "pod", pod.id, before=before, after=_snapshot(pod), request=request
    )
    return _out(pod, _counts(db).get(pod.id, 0))


@router.delete("/{pod_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_pod(pod_id: int, db: Db, user: AdminUser, request: Request) -> None:
    pod = _get(db, pod_id)
    using = list(db.scalars(select(Workspace.name).where(Workspace.pod_id == pod_id)))
    if using:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{pod.name} still carries: {', '.join(sorted(using))}"
        )
    audit.record(db, user, "delete", "pod", pod.id, before=_snapshot(pod), request=request)
    db.delete(pod)


def _public_https_host(url: str) -> str:
    """The pod URL's host, if it is HTTPS and resolves only to public addresses.

    The test button must not become a way to probe the server's own network.
    """
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The pod URL must start with https://")
    try:
        infos = socket.getaddrinfo(parsed.hostname, parsed.port or 443)
    except socket.gaierror as err:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"{parsed.hostname} does not resolve"
        ) from err
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if not address.is_global:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, f"{parsed.hostname} is not a public address"
            )
    return parsed.hostname


def probe(url: str) -> bool:
    """True when the pod answers HTTPS at all. The authenticated handshake with
    the service account arrives with the vault in Phase 4."""
    _public_https_host(url)
    try:
        httpx.get(url, timeout=8.0, follow_redirects=False)
    except httpx.HTTPError:
        return False
    return True


@router.post("/{pod_id}/test")
def test_pod(pod_id: int, db: Db, user: AdminUser, request: Request) -> PodOut:
    pod = _get(db, pod_id)
    if not pod.base_url:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Add the pod URL first")
    reachable = probe(pod.base_url)
    pod.status = PodStatus.connected if reachable else PodStatus.unreachable
    pod.checked_at = datetime.now(UTC)
    audit.record(
        db, user, "test", "pod", pod.id, after={"status": pod.status.value}, request=request
    )
    return _out(pod, _counts(db).get(pod.id, 0))


# -------------------------------------------------- the transformation file
MAX_TRANSFORMATION_BYTES = 20 * 1024 * 1024


@router.put("/{pod_id}/transformation-file")
def upload_transformation_file(
    pod_id: int,
    db: Db,
    user: AdminUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> PodOut:
    """The file this pod loads transformations from. Stored as uploaded;
    nothing reads its contents, so any file type is accepted."""
    pod = _get(db, pod_id)
    name = files.safe_name(file.filename, f"{pod.name}-transformation")
    data = files.read_upload(file, MAX_TRANSFORMATION_BYTES)
    suffix = "." + name.rsplit(".", 1)[1][:10] if "." in name else ""
    stored = files.save_bytes(data, f"pods/{pod.id}", suffix)
    current = pod.transformation_file
    if current is not None:
        files.delete(current.file_key)
    else:
        current = PodTransformationFile(pod_id=pod.id)
        db.add(current)
        pod.transformation_file = current
    current.file_name, current.file_key, current.size = name, stored.key, stored.size
    current.uploaded_by, current.uploaded_at = user.username, utcnow()
    audit.record(
        db, user, "upload transformation file", "pod", pod.id, after={"file": name}, request=request
    )
    db.flush()
    return _out(pod, _counts(db).get(pod.id, 0))


@router.get("/{pod_id}/transformation-file")
def download_transformation_file(pod_id: int, db: Db, user: AdminUser) -> Response:
    pod = _get(db, pod_id)
    current = pod.transformation_file
    if current is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No transformation file uploaded")
    return Response(
        content=files.path_of(current.file_key).read_bytes(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(current.file_name)}"},
    )


@router.delete("/{pod_id}/transformation-file")
def remove_transformation_file(pod_id: int, db: Db, user: AdminUser, request: Request) -> PodOut:
    pod = _get(db, pod_id)
    current = pod.transformation_file
    if current is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No transformation file uploaded")
    files.delete(current.file_key)
    db.delete(current)
    pod.transformation_file = None
    audit.record(db, user, "remove transformation file", "pod", pod.id, request=request)
    db.flush()
    return _out(pod, _counts(db).get(pod.id, 0))
