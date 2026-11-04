"""Pods: customers' Oracle HCM instances. Administrators register and change
them; an analyst sees the pods behind their workspaces plus any they were
allowed to load from."""

from collections import Counter
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import func, select

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.config import Settings, get_settings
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
from charlie.oracle.client import Handshake, OracleClient, handshake
from charlie.oracle.net import UnsafeTarget
from charlie.schemas.core import (
    AssignmentTypesOut,
    FileSummary,
    LookupCode,
    MiscSetupIn,
    PodIn,
    PodOut,
    PodPatch,
    PodSecretIn,
    misc_summary,
)
from charlie.services import audit, files, pod_attributes, secrets
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/pods", tags=["pods"])

SettingsDep = Annotated[Settings, Depends(get_settings)]


def _out(pod: Pod, workspace_count: int, can_load: bool = True) -> PodOut:
    out = PodOut.model_validate(pod)
    out.workspace_count = workspace_count
    out.can_load = can_load
    if pod.secret is not None:
        out.secret_set_at, out.secret_set_by = pod.secret.set_at, pod.secret.set_by
    out.misc_summary = misc_summary(pod.misc_setup)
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
    if any(
        field in changes and changes[field] != getattr(pod, field)
        for field in ("base_url", "service_account")
    ):
        _untested(pod)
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


def _untested(pod: Pod) -> None:
    """What the last check proved no longer holds."""
    pod.status, pod.checked_at, pod.check_detail, pod.checked_by = (
        PodStatus.not_tested,
        None,
        "",
        "",
    )


# ------------------------------------------------------------- the password
@router.put("/{pod_id}/secret")
def set_secret(
    pod_id: int,
    body: PodSecretIn,
    db: Db,
    user: AdminUser,
    request: Request,
    settings: SettingsDep,
) -> PodOut:
    """Stores the service account's password, encrypted (ADR 0007). Write-only."""
    pod = _get(db, pod_id)
    replacing = pod.secret is not None
    secrets.store(
        db, secrets.get_keyring(settings), pod, body.password.get_secret_value(), user.username
    )
    _untested(pod)
    action = "replace password" if replacing else "set password"
    audit.record(db, user, action, "pod", pod.id, request=request)
    db.flush()
    return _out(pod, _counts(db).get(pod.id, 0))


@router.delete("/{pod_id}/secret")
def clear_secret(pod_id: int, db: Db, user: AdminUser, request: Request) -> PodOut:
    pod = _get(db, pod_id)
    if not secrets.clear(pod):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No password is stored for this pod")
    _untested(pod)
    audit.record(db, user, "clear password", "pod", pod.id, request=request)
    db.flush()
    return _out(pod, _counts(db).get(pod.id, 0))


# -------------------------------------------------- miscellaneous setup
def _code(found: pod_attributes.Code) -> LookupCode:
    return LookupCode(value=found.value, meaning=found.meaning, enabled=found.enabled)


@router.get("/{pod_id}/assignment-types")
def assignment_types(pod_id: int, db: Db, user: StaffUser, lookup: str = "") -> AssignmentTypesOut:
    """The assignment types this instance has, and the action codes it holds.

    What a worker's hire, rehire, termination and global transfer are called
    depends on the kind of assignment, so the setup is written per type - and
    the types are the instance's own, read from the report it already runs
    rather than typed from memory (`services/pod_attributes`).

    `lookup` names the lookup to read them from, for an instance whose report
    binds `AssignmentType` to none: the dialog offers `lookups` and keeps the
    answer on the setup. Without it the pod answers for itself.
    """
    pod = _get(db, pod_id)
    asked = (lookup or (pod.misc_setup or {}).get("assignmentTypeLookup") or "").strip()
    name, found = pod_attributes.assignment_types(db, pod.id, asked)
    return AssignmentTypesOut(
        lookup=name,
        chosen=bool(asked) and asked == name,
        types=[_code(c) for c in found],
        lookups=pod_attributes.lookup_types(db, pod.id),
        action_codes=[
            _code(c)
            for name_of in pod_attributes.lookups_for(db, pod.id, pod_attributes.ACTION_CODE)
            for c in pod_attributes.codes(db, pod.id, name_of)
        ],
    )


@router.put("/{pod_id}/misc-setup")
def save_misc_setup(
    pod_id: int, body: MiscSetupIn, db: Db, user: AdminUser, request: Request
) -> PodOut:
    """Action codes and the status mapping for loads into this pod."""
    pod = _get(db, pod_id)
    setup = body.model_dump(mode="json", by_alias=True)
    pod.misc_setup = {**setup, "updatedBy": user.username, "updatedAt": utcnow().isoformat()}
    audit.record(db, user, "misc setup", "pod", pod.id, after=setup, request=request)
    db.flush()
    return _out(pod, _counts(db).get(pod.id, 0))


# ----------------------------------------------------------------- the test
def handshake_pod(pod: Pod, password: str) -> Handshake:
    """The real handshake with the pod's Oracle HCM (charlie.oracle)."""
    with OracleClient(pod.base_url, pod.service_account, password) as client:
        return handshake(client)


@router.post("/{pod_id}/test")
def test_pod(
    pod_id: int, db: Db, user: AdminUser, request: Request, settings: SettingsDep
) -> PodOut:
    pod = _get(db, pod_id)
    if not pod.base_url:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Add the pod URL first")
    try:
        password = secrets.reveal(secrets.get_keyring(settings), pod)
    except secrets.SecretError as err:
        result = Handshake(
            PodStatus.unreachable,
            f"This server cannot decrypt the stored password ({err}). Enter the password again.",
        )
    else:
        if not pod.service_account or password is None:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "Set the service account and its password first"
            )
        try:
            result = handshake_pod(pod, password)
        except UnsafeTarget as err:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err
    pod.status, pod.check_detail = result.status, result.detail
    pod.checked_at, pod.checked_by = utcnow(), user.username
    audit.record(
        db,
        user,
        "test",
        "pod",
        pod.id,
        after={"status": pod.status.value, "detail": pod.check_detail},
        request=request,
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
