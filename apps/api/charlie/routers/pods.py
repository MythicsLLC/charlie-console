"""Pods: customers' Oracle HCM instances. Administrators register and change
them; an analyst sees the pods behind their workspaces plus any they were
allowed to load from."""

from collections import Counter
from collections.abc import Sequence
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.config import Settings, get_settings
from charlie.models import (
    CatalogModule,
    Pod,
    PodModule,
    PodReport,
    PodStatus,
    PodTransformationFile,
    Report,
    Role,
    UserLoadPod,
    Workspace,
    WorkspaceMember,
)
from charlie.models.base import utcnow
from charlie.oracle.client import Handshake, OracleClient, handshake
from charlie.oracle.net import UnsafeTarget
from charlie.routers.catalog import plural
from charlie.schemas.core import (
    FileSummary,
    PodIn,
    PodOut,
    PodPatch,
    PodSecretIn,
)
from charlie.services import audit, files, secrets
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/pods", tags=["pods"])

SettingsDep = Annotated[Settings, Depends(get_settings)]


def _modules_of(db: Session, pod_ids: Sequence[int]) -> dict[int, list[tuple[int, str]]]:
    """Every listed pod's modules, in one query rather than one each.

    Ordered by name, so the chips on a row read the same way every time and
    the filter above them lines up with what is under it.
    """
    if not pod_ids:
        return {}
    rows = db.execute(
        select(PodModule.pod_id, CatalogModule.id, CatalogModule.name)
        .join(CatalogModule, CatalogModule.id == PodModule.module_id)
        .where(PodModule.pod_id.in_(pod_ids))
        .order_by(CatalogModule.name)
    ).all()
    found: dict[int, list[tuple[int, str]]] = {}
    for pod_id, module_id, name in rows:
        found.setdefault(pod_id, []).append((module_id, name))
    return found


def _reports_of(db: Session, pod_ids: Sequence[int]) -> dict[int, list[int]]:
    """Every listed pod's chosen reports, in one query rather than one each."""
    if not pod_ids:
        return {}
    rows = db.execute(
        select(PodReport.pod_id, PodReport.report_id).where(PodReport.pod_id.in_(pod_ids))
    ).all()
    found: dict[int, list[int]] = {}
    for pod_id, report_id in rows:
        found.setdefault(pod_id, []).append(report_id)
    return found


def _out(
    pod: Pod,
    workspace_count: int,
    can_load: bool = True,
    modules: Sequence[tuple[int, str]] = (),
    report_ids: Sequence[int] = (),
) -> PodOut:
    out = PodOut.model_validate(pod)
    out.workspace_count = workspace_count
    out.can_load = can_load
    out.module_ids = [module_id for module_id, _ in modules]
    out.module_names = [name for _, name in modules]
    out.report_ids = list(report_ids)
    if pod.secret is not None:
        out.secret_set_at, out.secret_set_by = pod.secret.set_at, pod.secret.set_by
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


def _check_modules(db: Session, module_ids: Sequence[int]) -> list[int]:
    """The modules a pod runs, as given, refusing any that is not a module.

    Checked here rather than left to the foreign key: the key would raise on
    commit, which reaches the caller as a 500 and says nothing about what was
    wrong with the request. Duplicates are dropped rather than refused - the
    same module twice is the same claim, and the primary key would call it a
    conflict the caller cannot act on.
    """
    wanted = list(dict.fromkeys(module_ids))
    if not wanted:
        return []
    known = set(db.scalars(select(CatalogModule.id).where(CatalogModule.id.in_(wanted))))
    missing = [m for m in wanted if m not in known]
    if missing:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"{plural(len(missing), 'module')} not in the HDL Library: "
            f"{', '.join(str(m) for m in missing)}",
        )
    return wanted


def _set_modules(db: Session, pod: Pod, module_ids: Sequence[int]) -> None:
    """Replace a pod's modules with exactly these.

    The whole set at once: a pod's modules are chosen together in one group
    of checkboxes, so what arrives is the answer, and anything not in it was
    unticked.
    """
    wanted = _check_modules(db, module_ids)
    db.execute(delete(PodModule).where(PodModule.pod_id == pod.id))
    for module_id in wanted:
        db.add(PodModule(pod_id=pod.id, module_id=module_id))
    db.flush()


def _set_reports(db: Session, pod: Pod, report_ids: Sequence[int]) -> None:
    """Replace a pod's chosen reports with exactly these.

    Checked here rather than left to the foreign key, for the reason the
    modules are: the key would raise on commit and reach the caller as a 500
    that says nothing about what was wrong with the request.
    """
    wanted = list(dict.fromkeys(report_ids))
    if wanted:
        known = set(db.scalars(select(Report.id).where(Report.id.in_(wanted))))
        missing = [r for r in wanted if r not in known]
        if missing:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"{plural(len(missing), 'report')} not in the Report Library: "
                f"{', '.join(str(r) for r in missing)}",
            )
    db.execute(delete(PodReport).where(PodReport.pod_id == pod.id))
    for report_id in wanted:
        db.add(PodReport(pod_id=pod.id, report_id=report_id))
    db.flush()


def _get(db: Db, pod_id: int) -> Pod:
    pod = db.get(Pod, pod_id)
    if pod is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pod not found")
    return pod


def _snapshot(db: Session, pod: Pod) -> dict[str, object]:
    return {
        "name": pod.name,
        "customer": pod.customer,
        "env": pod.env.value,
        "baseUrl": pod.base_url,
        "serviceAccount": pod.service_account,
        "modules": [name for _, name in _modules_of(db, [pod.id]).get(pod.id, [])],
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
    pods = list(db.scalars(query))
    ids = [p.id for p in pods]
    modules, chosen = _modules_of(db, ids), _reports_of(db, ids)
    return [
        _out(
            p,
            counts.get(p.id, 0),
            loadable is None or p.id in loadable,
            modules.get(p.id, []),
            chosen.get(p.id, []),
        )
        for p in pods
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
    _set_modules(db, pod, body.module_ids)
    _set_reports(db, pod, body.report_ids)
    audit.record(db, user, "create", "pod", pod.id, after=_snapshot(db, pod), request=request)
    return _out(
        pod,
        0,
        modules=_modules_of(db, [pod.id]).get(pod.id, []),
        report_ids=_reports_of(db, [pod.id]).get(pod.id, []),
    )


@router.patch("/{pod_id}")
def update_pod(pod_id: int, body: PodPatch, db: Db, user: AdminUser, request: Request) -> PodOut:
    pod = _get(db, pod_id)
    before = _snapshot(db, pod)
    changes = body.model_dump(exclude_unset=True, by_alias=False)
    if any(
        field in changes and changes[field] != getattr(pod, field)
        for field in ("base_url", "service_account")
    ):
        _untested(pod)
    # Their own tables, so not columns to set on the pod.
    module_ids = changes.pop("module_ids", None)
    report_ids = changes.pop("report_ids", None)
    for field, value in changes.items():
        setattr(pod, field, value)
    db.flush()
    if module_ids is not None:
        _set_modules(db, pod, module_ids)
    if report_ids is not None:
        _set_reports(db, pod, report_ids)
    audit.record(
        db, user, "update", "pod", pod.id, before=before, after=_snapshot(db, pod), request=request
    )
    return _out(
        pod,
        _counts(db).get(pod.id, 0),
        modules=_modules_of(db, [pod.id]).get(pod.id, []),
        report_ids=_reports_of(db, [pod.id]).get(pod.id, []),
    )


@router.delete("/{pod_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_pod(pod_id: int, db: Db, user: AdminUser, request: Request) -> None:
    pod = _get(db, pod_id)
    using = list(db.scalars(select(Workspace.name).where(Workspace.pod_id == pod_id)))
    if using:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{pod.name} still carries: {', '.join(sorted(using))}"
        )
    audit.record(db, user, "delete", "pod", pod.id, before=_snapshot(db, pod), request=request)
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
