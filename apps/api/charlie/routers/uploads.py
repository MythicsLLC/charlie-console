"""Pushing a business object's .dat to its pod (Phase 4.3): start, watch,
cancel, download what the load kept, and every call made to pods (the Logs
page). The worker does the pushing (charlie.workers); these routes only queue
and report.

Administrators see every upload; analysts those of workspaces they can
open; customers, read-only, those pushed into their pods (Phase 5).
"""

from dataclasses import asdict
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from charlie.auth.deps import CurrentUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.config import Settings, get_settings
from charlie.models import (
    FINISHED,
    ApiCall,
    CatalogBusinessObject,
    CustomerPod,
    LoadArchive,
    LoadMessage,
    Pod,
    Role,
    Upload,
    UploadAction,
    UploadPhase,
    Workspace,
)
from charlie.models.base import utcnow
from charlie.oracle import hdl
from charlie.schemas.uploads import (
    ApiCallBodyOut,
    ApiCallOut,
    ArchiveOut,
    ArchivePart,
    LoadMessageOut,
    LoadMessagesOut,
    PushGate,
    UploadIn,
    UploadOut,
)
from charlie.services import archive, audit, files, push
from charlie.services.access import require_workspace, workspaces_query
from charlie.services.dat_files import aware

router = APIRouter(prefix="/api", tags=["uploads"])

SettingsDep = Annotated[Settings, Depends(get_settings)]
LOG_LIMIT = 1000
LIST_LIMIT = 200
# A page of Oracle's messages. Enough to read down without asking again on
# every scroll, small enough that a load with thousands of them is not one
# response.
MESSAGE_PAGE = 100


def _visible(user: Account) -> Any:
    return workspaces_query(user).with_only_columns(Workspace.id).order_by(None)


def visible_uploads(user: Account) -> Any:
    """The uploads an account may see, as a WHERE clause."""
    if user.role is Role.admin:
        return true()
    if user.role is Role.customer:
        mine = select(CustomerPod.pod_id).where(CustomerPod.user_id == user.id)
        return Upload.pod_id.in_(mine)
    return Upload.workspace_id.in_(_visible(user))


def _get(db: Session, user: Account, upload_id: int) -> Upload:
    upload = db.scalar(select(Upload).where(Upload.id == upload_id, visible_uploads(user)))
    if upload is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Upload not found")
    return upload


def archive_out(kept: LoadArchive | None) -> ArchiveOut | None:
    """What this load kept, or None when it kept nothing: an upload queued
    before `load_archives` existed has no row and never will."""
    if kept is None:
        return None
    return ArchiveOut(
        parts=[ArchivePart(**asdict(part)) for part in archive.parts(kept)],
        wiped_at=aware(kept.wiped_at),
        wiped_rows=kept.wiped_rows,
    )


def upload_out(db: Session, upload: Upload, user: Account) -> UploadOut:
    kept = archive.of(db, upload.id)
    snap = push.snapshot(upload, kept)
    workspace = db.get(Workspace, upload.workspace_id)
    bo = db.get(CatalogBusinessObject, upload.business_object_id)
    pod = db.get(Pod, upload.pod_id)
    return UploadOut(
        id=upload.id,
        workspace_id=upload.workspace_id,
        workspace_name=workspace.name if workspace else "",
        business_object_id=upload.business_object_id,
        business_object=bo.name if bo else "",
        module=bo.module.name if bo else "",
        pod_id=upload.pod_id,
        pod_name=pod.name if pod else "",
        file_name=upload.file_name,
        status=snap["status"],
        phase=snap["phase"],
        file_action=snap["fileAction"],
        can_load=snap["canLoad"],
        steps=snap["steps"],
        counts=snap["counts"],
        content_id=upload.content_id,
        request_id=upload.request_id,
        error=upload.error,
        started_by=upload.started_by,
        started_at=aware(upload.started_at) or utcnow(),
        finished_at=aware(upload.finished_at),
        duration_seconds=snap["durationSeconds"],
        can_cancel=upload.status not in FINISHED
        and upload.phase is UploadPhase.ucm
        and not upload.request_id,
        # Not to a customer: the files are downloaded through a staff-only
        # route, and the console shows nothing it would then refuse (plan §6).
        archive=archive_out(kept) if user.role is not Role.customer else None,
    )


@router.post("/uploads", status_code=status.HTTP_201_CREATED)
def start_upload(
    body: UploadIn, db: Db, user: StaffUser, request: Request, settings: SettingsDep
) -> UploadOut:
    workspace = require_workspace(db, user, body.workspace_id)
    try:
        upload = push.start(
            db,
            settings,
            user.username,
            workspace,
            body.business_object_id,
            file_action=UploadAction(body.file_action),
        )
    except push.Blocked as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    audit.record(
        db,
        user,
        "push",
        "upload",
        upload.id,
        after={
            "file": upload.file_name,
            "pod": workspace.pod.name,
            "records": upload.records,
            "fileAction": upload.file_action.value,
        },
        request=request,
    )
    return upload_out(db, upload, user)


@router.post("/uploads/{upload_id}/load")
def load_upload(
    upload_id: int, db: Db, user: StaffUser, request: Request, settings: SettingsDep
) -> UploadOut:
    """Load a data set the pod imported and did not load.

    The second half of an import-only push. The pod already has the file, so
    nothing is sent again: the load goes on the same upload, against the same
    data set, and is watched by the worker like any other step. Staff only,
    and only in a workspace this account may open - the same reach as starting
    a push, because this is the half of one that reaches the records.
    """
    upload = _get(db, user, upload_id)
    require_workspace(db, user, upload.workspace_id)
    try:
        push.load_now(db, settings, upload)
    except push.Blocked as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    audit.record(
        db,
        user,
        "load data set",
        "upload",
        upload.id,
        after={
            "file": upload.file_name,
            "requestId": upload.request_id,
            "imported": upload.imported,
        },
        request=request,
    )
    return upload_out(db, upload, user)


@router.get("/uploads")
def list_uploads(
    db: Db,
    user: CurrentUser,
    workspace_id: Annotated[int | None, Query(alias="workspaceId")] = None,
    business_object_id: Annotated[int | None, Query(alias="businessObjectId")] = None,
) -> list[UploadOut]:
    query = select(Upload).where(visible_uploads(user))
    if workspace_id is not None:
        query = query.where(Upload.workspace_id == workspace_id)
    if business_object_id is not None:
        query = query.where(Upload.business_object_id == business_object_id)
    rows = db.scalars(query.order_by(Upload.started_at.desc(), Upload.id.desc()).limit(LIST_LIMIT))
    return [upload_out(db, u, user) for u in rows]


@router.get("/uploads/gate")
def gate(
    db: Db,
    user: StaffUser,
    settings: SettingsDep,
    workspace_id: Annotated[int, Query(alias="workspaceId")],
    business_object_id: Annotated[int, Query(alias="businessObjectId")],
) -> PushGate:
    """Whether Start upload would be accepted now, and if not, why. Nothing starts."""
    workspace = require_workspace(db, user, workspace_id)
    problem, _ = push.check(db, settings, workspace, business_object_id)
    return PushGate(blocked_reason=problem)


@router.get("/uploads/{upload_id}")
def get_upload(upload_id: int, db: Db, user: CurrentUser) -> UploadOut:
    return upload_out(db, _get(db, user, upload_id), user)


@router.get("/uploads/{upload_id}/archive/{kind}")
def download_archived(upload_id: int, kind: str, db: Db, user: StaffUser) -> Response:
    """One of the three files this load kept: the workbook that came in, the
    .dat that went out, or Oracle's error report.

    The only way back to the customer's records once a load has finished:
    they are taken out of the database by then (`charlie.services.wipe`), and
    these files are what the archive holds instead.
    """
    upload = _get(db, user, upload_id)
    kept = archive.of(db, upload.id)
    held = archive.file_of(kept, kind) if kept else None
    if held is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"This load has no {kind} file to download")
    key, name, media_type = held
    path = files.path_of(key)
    if not path.is_file():
        raise HTTPException(status.HTTP_410_GONE, f"{name} is no longer on the server")
    return Response(
        content=path.read_bytes(),
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


@router.get("/uploads/{upload_id}/messages")
def load_messages(
    upload_id: int,
    db: Db,
    user: StaffUser,
    errors_only: Annotated[bool, Query(alias="errorsOnly")] = False,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=MESSAGE_PAGE * 5)] = MESSAGE_PAGE,
) -> LoadMessagesOut:
    """What Oracle said about this load, a page at a time.

    Staff only, like the archived files: a message carries the customer's own
    key. The totals are of the whole set rather than the page, so a reader
    paging through them is not told a different story each time.
    """
    upload = _get(db, user, upload_id)
    by_severity = dict(
        db.execute(
            select(LoadMessage.severity, func.count())
            .where(LoadMessage.upload_id == upload.id)
            .group_by(LoadMessage.severity)
        ).all()
    )
    total = sum(by_severity.values())
    query = select(LoadMessage).where(LoadMessage.upload_id == upload.id)
    if errors_only:
        query = query.where(LoadMessage.severity == "error")
    rows = db.scalars(
        query.order_by(LoadMessage.position, LoadMessage.id).offset(offset).limit(limit)
    )
    return LoadMessagesOut(
        items=[
            LoadMessageOut(
                id=row.id,
                line=row.line,
                dat_file=row.dat_file,
                business_object=row.business_object,
                process=row.process,
                user_key=row.user_key,
                source_system_owner=row.source_system_owner,
                source_system_id=row.source_system_id,
                kind=row.kind,
                severity=row.severity,
                text=row.text,
                details=row.details,
            )
            for row in rows
        ],
        total=total,
        errors=by_severity.get("error", 0),
        warnings=by_severity.get("warning", 0),
        offset=offset,
        # Not stored: the fetch stops at this many, so holding exactly that
        # many is what being cut short looks like.
        truncated=total >= hdl.MAX_MESSAGES,
    )


@router.post("/uploads/{upload_id}/cancel")
def cancel_upload(upload_id: int, db: Db, user: StaffUser, request: Request) -> UploadOut:
    upload = _get(db, user, upload_id)
    try:
        push.cancel(upload, user.username)
    except push.Blocked as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    audit.record(db, user, "cancel push", "upload", upload.id, request=request)
    return upload_out(db, upload, user)


@router.get("/logs")
def logs(
    db: Db,
    user: StaffUser,
    errors_only: Annotated[bool, Query(alias="errorsOnly")] = False,
    upload_id: Annotated[int | None, Query(alias="uploadId")] = None,
) -> list[ApiCallOut]:
    """Every call made to a pod for the uploads this account can see, newest first."""
    query = (
        select(ApiCall, Upload, Pod.name, CatalogBusinessObject.name, Workspace.name)
        .join(Upload, ApiCall.upload_id == Upload.id)
        .join(Pod, Pod.id == Upload.pod_id)
        .join(CatalogBusinessObject, CatalogBusinessObject.id == Upload.business_object_id)
        .join(Workspace, Workspace.id == Upload.workspace_id)
        .where(Upload.workspace_id.in_(_visible(user)))
    )
    if upload_id is not None:
        query = query.where(ApiCall.upload_id == upload_id)
    if errors_only:
        query = query.where((ApiCall.status.is_(None)) | (ApiCall.status >= 400))
    rows = db.execute(query.order_by(ApiCall.at.desc(), ApiCall.id.desc()).limit(LOG_LIMIT))
    return [
        ApiCallOut(
            id=call.id,
            upload_id=call.upload_id,
            method=call.method,
            path=call.path,
            status=call.status,
            summary=call.summary,
            response_bytes=call.response_bytes,
            content_type=call.content_type,
            has_response=bool(call.response),
            latency_ms=call.latency_ms,
            at=aware(call.at) or call.at,
            file_name=upload.file_name,
            pod_name=pod_name,
            business_object=bo_name,
            workspace_name=workspace_name,
        )
        for call, upload, pod_name, bo_name, workspace_name in rows
    ]


@router.get("/logs/{call_id}/response")
def log_response(call_id: int, db: Db, user: StaffUser) -> ApiCallBodyOut:
    """What the pod answered one call with, whole.

    A row at a time rather than with the list: every call a push makes keeps
    its answer, and a thousand of them in one response would be megabytes
    nobody asked to download. Scoped exactly as the list is - the call has to
    belong to an upload in a workspace this account can see - and a call it
    cannot see is a 404, not a 403, so the log cannot be used to find out
    which uploads exist.
    """
    row = db.execute(
        select(ApiCall)
        .join(Upload, ApiCall.upload_id == Upload.id)
        .where(ApiCall.id == call_id, Upload.workspace_id.in_(_visible(user)))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such call")
    return ApiCallBodyOut(
        id=row.id,
        text=row.response,
        size=row.response_bytes,
        content_type=row.content_type,
        cut=bool(row.response) and len(row.response) < row.response_bytes,
        wiped=not row.response and row.response_bytes > 0,
    )
