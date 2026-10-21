"""Phase 5: the customer dashboard, the audit trail, and exporting both.

Pushes follow the same scope everywhere (charlie.routers.uploads
.visible_uploads): administrators all, analysts their workspaces', customers
their pods'. The activity trail (audit_events, append-only) is for
administrators. Exports are CSV for Excel (UTF-8 with a BOM), neutralise
spreadsheet formulas, and are themselves audited.
"""

import csv
import io
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, CurrentUser, Db
from charlie.auth.directory import Account
from charlie.models import (
    AuditEvent,
    CatalogBusinessObject,
    CustomerPod,
    Pod,
    Role,
    Upload,
    UploadStatus,
    Workspace,
)
from charlie.routers.uploads import upload_out, visible_uploads
from charlie.schemas.audit import AuditEventOut, DashboardOut, DashboardPod
from charlie.services import audit
from charlie.services.dat_files import aware

router = APIRouter(prefix="/api", tags=["audit"])
EXPORT_LIMIT = 50_000
EVENTS_LIMIT = 500
RECENT = 100


def _cell(value: Any) -> str:
    """A CSV cell a spreadsheet will not run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _csv(name: str, header: list[str], rows: list[list[Any]]) -> Response:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(header)
    writer.writerows([[_cell(v) for v in row] for row in rows])
    return Response(
        content="\ufeff" + buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


def _pods_for(db: Session, user: Account) -> list[Pod]:
    query = select(Pod).order_by(Pod.name)
    if user.role is Role.customer:
        query = query.where(
            Pod.id.in_(select(CustomerPod.pod_id).where(CustomerPod.user_id == user.id))
        )
    elif user.role is Role.analyst:
        query = query.where(Pod.id.in_(select(Upload.pod_id).where(visible_uploads(user))))
    return list(db.scalars(query))


# ------------------------------------------------------------ dashboard
@router.get("/dashboard")
def dashboard(db: Db, user: CurrentUser) -> DashboardOut:
    """Pushes into the pods this account can see: a card per pod, the latest pushes."""
    pods = _pods_for(db, user)
    counts: dict[tuple[int, UploadStatus], int] = {
        (pod_id, status): n
        for pod_id, status, n in db.execute(
            select(Upload.pod_id, Upload.status, func.count())
            .where(visible_uploads(user))
            .group_by(Upload.pod_id, Upload.status)
        )
    }
    last = dict(
        db.execute(
            select(Upload.pod_id, func.max(Upload.started_at))
            .where(visible_uploads(user))
            .group_by(Upload.pod_id)
        ).all()
    )
    cards = []
    for pod in pods:

        def n(status: UploadStatus, pod_id: int = pod.id) -> int:
            return counts.get((pod_id, status), 0)

        cards.append(
            DashboardPod(
                id=pod.id,
                name=pod.name,
                customer=pod.customer,
                env=pod.env,
                pushes=sum(v for (pid, _), v in counts.items() if pid == pod.id),
                succeeded=n(UploadStatus.succeeded),
                with_errors=n(UploadStatus.completed_with_errors),
                failed=n(UploadStatus.failed),
                running=n(UploadStatus.queued) + n(UploadStatus.in_progress),
                last_push_at=aware(last.get(pod.id)),
            )
        )
    recent = db.scalars(
        select(Upload)
        .where(visible_uploads(user))
        .order_by(Upload.started_at.desc(), Upload.id.desc())
        .limit(RECENT)
    )
    return DashboardOut(pods=cards, uploads=[upload_out(db, u, user) for u in recent])


# --------------------------------------------------------------- pushes
@router.get("/audit/uploads.csv")
def export_uploads(
    db: Db,
    user: CurrentUser,
    request: Request,
    status: Annotated[UploadStatus | None, Query()] = None,
    pod_id: Annotated[int | None, Query(alias="podId")] = None,
) -> Response:
    query = (
        select(Upload, Pod.name, CatalogBusinessObject.name, Workspace.name)
        .join(Pod, Pod.id == Upload.pod_id)
        .join(CatalogBusinessObject, CatalogBusinessObject.id == Upload.business_object_id)
        .join(Workspace, Workspace.id == Upload.workspace_id)
        .where(visible_uploads(user))
    )
    if status is not None:
        query = query.where(Upload.status == status)
    if pod_id is not None:
        query = query.where(Upload.pod_id == pod_id)
    rows = [
        [
            u.id,
            aware(u.started_at),
            aware(u.finished_at),
            u.status.value,
            u.file_name,
            bo,
            pod,
            workspace if user.role is not Role.customer else "",
            u.started_by,
            u.records,
            u.loaded,
            u.errors,
            u.content_id,
            u.request_id,
            u.error,
        ]
        for u, pod, bo, workspace in db.execute(
            query.order_by(Upload.started_at.desc(), Upload.id.desc()).limit(EXPORT_LIMIT)
        )
    ]
    audit.record(db, user, "export", "uploads", after={"rows": len(rows)}, request=request)
    header = [
        "Upload",
        "Started",
        "Finished",
        "Status",
        "File",
        "Business object",
        "Pod",
        "Workspace",
        "Pushed by",
        "Records",
        "Loaded",
        "Errors",
        "ContentId",
        "RequestId",
        "Error",
    ]
    return _csv(f"mythics-pushes-{datetime.now():%Y%m%d}.csv", header, rows)


# ------------------------------------------------------------- activity
def _events(
    db: Session,
    entity: str | None,
    actor: str | None,
    since: datetime | None,
    until: datetime | None,
    limit: int,
) -> list[AuditEvent]:
    query = select(AuditEvent)
    if entity:
        query = query.where(AuditEvent.entity == entity)
    if actor:
        query = query.where(AuditEvent.actor_name == actor)
    if since:
        query = query.where(AuditEvent.at >= since)
    if until:
        query = query.where(AuditEvent.at <= until)
    return list(db.scalars(query.order_by(AuditEvent.at.desc(), AuditEvent.id.desc()).limit(limit)))


Entity = Annotated[str | None, Query(max_length=60)]
Actor = Annotated[str | None, Query(max_length=120)]


@router.get("/audit/events")
def events(
    db: Db,
    user: AdminUser,
    entity: Entity = None,
    actor: Actor = None,
    since: datetime | None = None,
    until: datetime | None = None,
) -> list[AuditEventOut]:
    return [
        AuditEventOut(
            id=e.id,
            at=aware(e.at) or e.at,
            actor_name=e.actor_name,
            action=e.action,
            entity=e.entity,
            entity_id=e.entity_id,
            before=e.before,
            after=e.after,
            ip=e.ip,
        )
        for e in _events(db, entity, actor, since, until, EVENTS_LIMIT)
    ]


@router.get("/audit/events.csv")
def export_events(
    db: Db,
    user: AdminUser,
    request: Request,
    entity: Entity = None,
    actor: Actor = None,
    since: datetime | None = None,
    until: datetime | None = None,
) -> Response:
    found = _events(db, entity, actor, since, until, EXPORT_LIMIT)
    audit.record(db, user, "export", "audit events", after={"rows": len(found)}, request=request)
    rows = [
        [aware(e.at), e.actor_name, e.action, e.entity, e.entity_id, e.before, e.after, e.ip]
        for e in found
    ]
    header = ["When", "Who", "Action", "Entity", "Id", "Before", "After", "IP"]
    return _csv(f"mythics-activity-{datetime.now():%Y%m%d}.csv", header, rows)
