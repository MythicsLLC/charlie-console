"""The Report Library (administrators edit, analysts read), trying a report on
a pod, and loading pods' reference data (Phase 4.4). Loading is open to
administrators and to analysts allowed to load from that pod."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.config import Settings, get_settings
from charlie.models import (
    LOAD_FINISHED,
    CatalogModule,
    LoadKind,
    Pod,
    PodReferenceData,
    PodReport,
    ReferenceLoad,
    ReferenceLoadItem,
    Report,
    ReportCategory,
    Role,
    UserLoadPod,
)
from charlie.oracle.client import OracleClient
from charlie.schemas.reports import (
    CatalogItemOut,
    LoadIn,
    LoadItemOut,
    LoadOut,
    ReferenceOut,
    ReportColumn,
    ReportIn,
    ReportOut,
    ReportPatch,
    TargetColumn,
    TargetOut,
    TryIn,
    TryOut,
)
from charlie.services import audit, reference_loads, reports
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
def _out(report: Report) -> ReportOut:
    """A report as the API shows it, always naming the table it fills: a row
    a build one release back inserted arrives without one."""
    return ReportOut(
        id=report.id,
        name=report.name,
        catalog_path=report.catalog_path,
        category=report.category,
        module_id=report.module_id,
        module_name=report.module.name if report.module else "",
        attribute_format=report.attribute_format,
        table_name=reports.table_of(report),
        columns=[ReportColumn.model_validate(c) for c in report.columns or []],
        columns_at=report.columns_at,
        params=report.params,
        created_by=report.created_by,
        created_at=report.created_at,
    )


def _module_exists(db: Session, module_id: int | None) -> None:
    """A report may name a module of the HDL Library, and only one of those.

    Checked here rather than left to the foreign key: the key would raise on
    commit, which reaches the caller as a 500 and says nothing about what was
    wrong with the request.
    """
    if module_id is None:
        return
    if not db.scalar(select(CatalogModule.id).where(CatalogModule.id == module_id)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That module is not in the HDL Library")


@router.get("/reports")
def list_reports(db: Db, user: StaffUser) -> list[ReportOut]:
    return [_out(r) for r in db.scalars(select(Report).order_by(Report.name))]


@router.get("/reports/targets")
def targets(user: StaffUser) -> list[TargetOut]:
    """The built-in reference tables, which a report may be pointed at to fill
    instead of a table of its own. Their columns keep their types; a report
    need not return all of them."""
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
    path: Annotated[str, Query(min_length=1, max_length=500)] = "/",
) -> list[CatalogItemOut]:
    """Folders and reports in a pod's BI Publisher catalog, to pick a report."""
    pod = _pod(db, user, pod_id)
    try:
        items = reports.browse(settings, pod, reports.catalog_path(path), connect)
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    return [CatalogItemOut(name=i.name, path=i.path, kind=i.kind) for i in items]


def _free_table(db: Session, table_name: str, report_id: int | None = None) -> str:
    if table_name in reports.taken_tables(db, report_id):
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{table_name} is already filled by another report"
        )
    return table_name


@router.post("/reports", status_code=status.HTTP_201_CREATED)
def create_report(body: ReportIn, db: Db, user: AdminUser, request: Request) -> ReportOut:
    if db.scalar(select(Report.id).where(Report.name == body.name)):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{body.name} is already in the library")
    _module_exists(db, body.module_id)
    fields = body.model_dump()
    chosen = fields.pop("table_name", None)
    table_name = (
        _free_table(db, chosen)
        if chosen
        else reports.table_name_for(body.name, reports.taken_tables(db))
    )
    report = Report(**fields, table_name=table_name, created_by=user.username)
    db.add(report)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "report",
        report.id,
        after={**body.model_dump(mode="json"), "tableName": table_name},
        request=request,
    )
    return _out(report)


@router.patch("/reports/{report_id}")
def update_report(
    report_id: int, body: ReportPatch, db: Db, user: AdminUser, request: Request
) -> ReportOut:
    report = _report(db, report_id)
    changes = body.model_dump(exclude_unset=True)
    # `exclude_unset` is what separates "leave the module alone" from "take it
    # off": only a body that named the field at all reaches this.
    if "module_id" in changes:
        _module_exists(db, changes["module_id"])
    table_name = changes.pop("table_name", None)
    for field, value in changes.items():
        setattr(report, field, value)
    if table_name:
        # The rows pods already loaded move with it, so none are orphaned.
        reports.rename_table(db, report, _free_table(db, table_name, report.id))
    db.flush()
    if "module_id" in changes:
        # Setting the column does not move the object the relationship is
        # already holding: without this the answer carries the module the
        # report was in a moment ago, which is the one thing the caller just
        # changed. Expiring it makes the next read fetch the new one.
        db.expire(report, ["module"])
    audit.record(
        db,
        user,
        "update",
        "report",
        report.id,
        after=body.model_dump(mode="json", exclude_unset=True),
        request=request,
    )
    return _out(report)


@router.delete("/reports/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_report(report_id: int, db: Db, user: AdminUser, request: Request) -> None:
    report = _report(db, report_id)
    audit.record(
        db,
        user,
        "delete",
        "report",
        report.id,
        before={"name": report.name, "tableName": reports.table_of(report)},
        request=request,
    )
    # Its table leaves the schema with it, so the rows pods loaded go too
    # rather than sitting under a name nothing can read.
    db.execute(delete(PodReferenceData).where(PodReferenceData.report_id == report.id))
    db.delete(report)


@router.post("/reports/{report_id}/try", status_code=status.HTTP_202_ACCEPTED)
def try_report(
    report_id: int, body: TryIn, db: Db, user: AdminUser, settings: SettingsDep
) -> LoadOut:
    """Queues the report against a pod to see what it returns. Answers at
    once with the batch to watch: the report itself takes minutes, so it is
    run by the worker like any other (poll
    `/api/pods/{podId}/reference/loads/{id}`). No rows are stored; the
    columns it returned are, and its first rows come back as the preview."""
    report = _report(db, report_id)
    pod = _pod(db, user, body.pod_id)
    return _queue(db, pod, [report], user, kind=LoadKind.try_)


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
        batch_at=aware(row.batch_at),
        load_id=row.load_id,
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


# ----------------------------------------------- running them in the worker
def _item_out(item: ReferenceLoadItem) -> LoadItemOut:
    return LoadItemOut(
        id=item.id,
        report_id=item.report_id,
        report_name=item.report_name,
        category=item.category,
        table_name=item.table_name,
        status=item.status,
        rows=item.rows,
        error=item.error,
        started_at=aware(item.started_at),
        finished_at=aware(item.finished_at),
    )


def _load_out(load: ReferenceLoad) -> LoadOut:
    done, total = reference_loads.progress(load)
    shown = next((i.preview for i in load.items if i.preview), None)
    return LoadOut(
        id=load.id,
        pod_id=load.pod_id,
        kind=load.kind,
        status=load.status,
        error=load.error,
        started_by=load.started_by,
        started_at=aware(load.started_at) or load.started_at,
        finished_at=aware(load.finished_at),
        done=done,
        total=total,
        rows=sum(i.rows for i in load.items),
        finished=load.status in LOAD_FINISHED,
        items=[_item_out(i) for i in load.items],
        preview=TryOut.model_validate(shown) if shown else None,
    )


def _queue(
    db: Session,
    pod: Pod,
    to_run: list[Report],
    user: Account,
    *,
    kind: LoadKind = LoadKind.load,
    request: Request | None = None,
) -> LoadOut:
    try:
        load = reference_loads.start(db, pod, to_run, user.username, kind=kind)
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err
    if kind is LoadKind.load:
        audit.record(
            db,
            user,
            "load reference data",
            "pod",
            pod.id,
            after={"load": load.id, "reports": [r.name for r in to_run]},
            request=request,
        )
    return _load_out(load)


def _load(db: Session, pod: Pod, load_id: int) -> ReferenceLoad:
    load = db.get(ReferenceLoad, load_id)
    if load is None or load.pod_id != pod.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Load not found")
    return load


@router.post("/pods/{pod_id}/reference/loads", status_code=status.HTTP_202_ACCEPTED)
def start_load(pod_id: int, body: LoadIn, db: Db, user: StaffUser, request: Request) -> LoadOut:
    """Queues a batch of reports against a pod and answers at once.

    With no body it runs every lookup and mandatory-fields report, which is
    the point: they are asked for in one batch, and every table the batch
    fills is stamped with the moment it started, so the pod's reference data
    is one load taken together rather than tables fetched on different days.
    """
    pod = _pod(db, user, pod_id)
    try:
        to_run = reference_loads.reports_to_run(
            db,
            report_ids=body.report_ids,
            categories=body.categories or [ReportCategory.lookup, ReportCategory.mandatory],
            chosen_by_pod=list(
                db.scalars(select(PodReport.report_id).where(PodReport.pod_id == pod.id))
            ),
        )
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(err)) from err
    return _queue(db, pod, to_run, user, request=request)


@router.get("/pods/{pod_id}/reference/loads/latest")
def latest_load(pod_id: int, db: Db, user: StaffUser) -> LoadOut | None:
    """The batch the pod's page should show: the one running, or the last."""
    pod = _pod(db, user, pod_id)
    load = reference_loads.latest(db, pod.id)
    return _load_out(load) if load else None


@router.get("/pods/{pod_id}/reference/loads/{load_id}")
def read_load(pod_id: int, load_id: int, db: Db, user: StaffUser) -> LoadOut:
    """What a batch has done so far. This is what the browser polls."""
    return _load_out(_load(db, _pod(db, user, pod_id), load_id))


@router.post("/pods/{pod_id}/reference/loads/{load_id}/retry")
def retry_load(pod_id: int, load_id: int, db: Db, user: StaffUser) -> LoadOut:
    """Puts the reports that failed back on the queue, leaving the rest."""
    load = _load(db, _pod(db, user, pod_id), load_id)
    try:
        return _load_out(reference_loads.retry(db, load))
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err


@router.post("/pods/{pod_id}/reference/loads/{load_id}/cancel")
def cancel_load(pod_id: int, load_id: int, db: Db, user: StaffUser) -> LoadOut:
    """Stops a batch. A report already running on the pod is left to finish."""
    load = _load(db, _pod(db, user, pod_id), load_id)
    try:
        return _load_out(reference_loads.cancel(db, load))
    except reports.ReportError as err:
        raise HTTPException(status.HTTP_409_CONFLICT, str(err)) from err


@router.post("/pods/{pod_id}/reference/{report_id}", status_code=status.HTTP_202_ACCEPTED)
def load_reference(
    pod_id: int, report_id: int, db: Db, user: StaffUser, request: Request
) -> LoadOut:
    """One report on its own, as a batch of one: the same queue, so loading a
    single report and loading the set behave and look the same."""
    pod = _pod(db, user, pod_id)
    return _queue(db, pod, [_report(db, report_id)], user, request=request)


@router.delete("/pods/{pod_id}/reference/{report_id}", status_code=status.HTTP_204_NO_CONTENT)
def clear_reference(pod_id: int, report_id: int, db: Db, user: AdminUser, request: Request) -> None:
    """Throws away what this pod holds from one report.

    The report stays in the library and every other pod keeps its own rows:
    this is one pod's copy of one table, for when it was loaded from the
    wrong place or is stale enough to be worse than nothing. Loading the
    report again brings it back.
    """
    pod = _pod(db, user, pod_id)
    report = _report(db, report_id)
    table = reports.table_of(report)
    held = db.get(PodReferenceData, (pod.id, table))
    if held is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{pod.name} holds nothing from {report.name}"
        )
    audit.record(
        db,
        user,
        "clear reference data",
        "pod",
        pod.id,
        before={"report": report.name, "table": table, "rows": held.row_count},
        request=request,
    )
    db.delete(held)
