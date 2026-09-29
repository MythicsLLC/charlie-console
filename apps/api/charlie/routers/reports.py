"""The Report Library (administrators edit, analysts read), trying a report on
a pod, and loading pods' reference data (Phase 4.4). Loading is open to
administrators and to analysts allowed to load from that pod."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.config import Settings, get_settings
from charlie.models import Pod, PodReferenceData, Report, Role, UserLoadPod
from charlie.oracle.client import OracleClient
from charlie.schemas.reports import (
    CatalogItemOut,
    ReferenceOut,
    ReportIn,
    ReportOut,
    ReportPatch,
    TargetColumn,
    TargetOut,
    TryIn,
    TryOut,
)
from charlie.services import audit, reports
from charlie.services.dat_files import aware

router = APIRouter(prefix="/api", tags=["reports"])
SettingsDep = Annotated[Settings, Depends(get_settings)]
PREVIEW_ROWS = 20


def connect(pod: Pod, password: str) -> OracleClient:
    return OracleClient(pod.base_url, pod.service_account, password)


def _report(db: Session, report_id: int) -> Report:
    report = db.get(Report, report_id)
    if report is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Report not found")
    return report


def _pod(db: Session, user: Account, pod_id: int) -> Pod:
    pod = db.get(Pod, pod_id)
    allowed = user.role is Role.admin or db.scalar(
        select(UserLoadPod.pod_id).where(
            UserLoadPod.user_id == user.id, UserLoadPod.pod_id == pod_id
        )
    )
    if pod is None or not allowed:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pod not found")
    return pod


# ---------------------------------------------------------- the library
@router.get("/reports")
def list_reports(db: Db, user: StaffUser) -> list[ReportOut]:
    return [ReportOut.model_validate(r) for r in db.scalars(select(Report).order_by(Report.name))]


@router.get("/reports/targets")
def targets(user: StaffUser) -> list[TargetOut]:
    """The reference tables a report can fill, with the columns it must return."""
    return [
        TargetOut(
            name=t.name,
            description=t.description,
            columns=[TargetColumn(name=c.name, type=c.type) for c in t.columns],
        )
        for t in reports.TARGETS.values()
    ]


@router.get("/reports/catalog")
def browse_catalog(
    db: Db,
    user: AdminUser,
    settings: SettingsDep,
    pod_id: Annotated[int, Query(alias="podId")],
    path: Annotated[str, Query(min_length=1, max_length=500, pattern=r"^/")] = "/",
) -> list[CatalogItemOut]:
    """Folders and reports in a pod's BI Publisher catalog, to pick a report."""
    pod = _pod(db, user, pod_id)
    try:
        items = reports.browse(settings, pod, path, connect)
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    return [CatalogItemOut(name=i.name, path=i.path, kind=i.kind) for i in items]


@router.post("/reports", status_code=status.HTTP_201_CREATED)
def create_report(body: ReportIn, db: Db, user: AdminUser, request: Request) -> ReportOut:
    if db.scalar(select(Report.id).where(Report.name == body.name)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{body.name} is already in the library")
    report = Report(**body.model_dump(), created_by=user.username)
    db.add(report)
    db.flush()
    audit.record(
        db, user, "create", "report", report.id, after=body.model_dump(mode="json"), request=request
    )
    return ReportOut.model_validate(report)


@router.patch("/reports/{report_id}")
def update_report(
    report_id: int, body: ReportPatch, db: Db, user: AdminUser, request: Request
) -> ReportOut:
    report = _report(db, report_id)
    changes = body.model_dump(exclude_unset=True)
    for field, value in changes.items():
        setattr(report, field, value)
    db.flush()
    audit.record(
        db,
        user,
        "update",
        "report",
        report.id,
        after=body.model_dump(mode="json", exclude_unset=True),
        request=request,
    )
    return ReportOut.model_validate(report)


@router.delete("/reports/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_report(report_id: int, db: Db, user: AdminUser, request: Request) -> None:
    report = _report(db, report_id)
    audit.record(
        db, user, "delete", "report", report.id, before={"name": report.name}, request=request
    )
    db.delete(report)


@router.post("/reports/{report_id}/try")
def try_report(
    report_id: int, body: TryIn, db: Db, user: AdminUser, settings: SettingsDep
) -> TryOut:
    """Runs the report on a pod and shows its first rows. Stores nothing."""
    report = _report(db, report_id)
    pod = _pod(db, user, body.pod_id)
    try:
        fitted = reports.fetch(settings, pod, report, connect)
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    columns = [c.name for c in fitted.table.columns]
    return TryOut(
        columns=columns,
        rows=[
            ["" if r[c] is None else str(r[c]) for c in columns] for r in fitted.rows[:PREVIEW_ROWS]
        ],
        total=len(fitted.rows),
    )


# ------------------------------------------------- a pod's reference data
def _reference_out(db: Session, row: PodReferenceData) -> ReferenceOut:
    report = db.get(Report, row.report_id) if row.report_id else None
    return ReferenceOut(
        table=row.table_name,
        report_id=row.report_id,
        report_name=report.name if report else "",
        rows=row.row_count,
        loaded_by=row.loaded_by,
        loaded_at=aware(row.loaded_at) or row.loaded_at,
    )


@router.get("/pods/{pod_id}/reference")
def pod_reference(pod_id: int, db: Db, user: StaffUser) -> list[ReferenceOut]:
    pod = _pod(db, user, pod_id)
    rows = db.scalars(
        select(PodReferenceData)
        .where(PodReferenceData.pod_id == pod.id)
        .order_by(PodReferenceData.table_name)
    )
    return [_reference_out(db, r) for r in rows]


@router.post("/pods/{pod_id}/reference/{report_id}")
def load_reference(
    pod_id: int, report_id: int, db: Db, user: StaffUser, request: Request, settings: SettingsDep
) -> ReferenceOut:
    pod = _pod(db, user, pod_id)
    report = _report(db, report_id)
    try:
        row = reports.load(db, settings, pod, report, user.username, connect)
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    audit.record(
        db,
        user,
        "load reference data",
        "pod",
        pod.id,
        after={"report": report.name, "table": row.table_name, "rows": row.row_count},
        request=request,
    )
    return _reference_out(db, row)
