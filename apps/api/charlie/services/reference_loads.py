"""Running BI Publisher reports in the worker, in batches (Phase 4.4).

A customer's lookups or mandatory-fields report runs for ten to fifteen
minutes on a busy pod. That cannot happen inside an API request (ADR 0008),
so a request only writes a batch row and the worker runs it; the browser
polls the batch and watches it fill.

The batch is also what keeps lookups and mandatory fields in step. They are
asked for together, every row the batch writes is stamped with the batch's
`started_at`, and a pod's reference data is then one load taken at one
moment rather than a pile of tables fetched on different afternoons.

How a batch is advanced, and why in three transactions:

1. Claim the batch and mark its next report Running. Short; commits.
2. Run the report on the pod. **No transaction is open** - this is the ten
   to fifteen minutes, and an idle transaction that long holds back vacuum
   and trips PostgreSQL's own idle timeouts.
3. Store the rows and finish the item. Short; commits.

So a worker restarted mid-batch resumes at the next unfinished report rather
than running the finished ones again. While step 2 runs, the batch is leased
(`next_poll_at` is set past the report's own deadline) so a second worker
cannot start another of its reports against the same pod at the same time.
"""

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import Settings
from charlie.models import (
    ItemStatus,
    LoadKind,
    LoadStatus,
    Pod,
    ReferenceLoad,
    ReferenceLoadItem,
    Report,
    ReportCategory,
)
from charlie.models.base import utcnow
from charlie.oracle.client import OracleClient
from charlie.services import reports
from charlie.services.dat_files import aware
from charlie.services.reports import ReportError

log = logging.getLogger("charlie.reference_loads")

PREVIEW_ROWS = 20
# How long after a report's own deadline the batch is considered abandoned
# (the worker was killed mid-call), so another worker may take it on.
GRACE = timedelta(minutes=2)
# An abandoned report is put back once. Re-running one is safe - its rows
# replace what was there - but a report that keeps killing its worker is a
# problem to show, not to spin on.
ATTEMPTS_ALLOWED = 2
# Lookups first: they are the smaller reports, so the first tiles fill while
# the long mandatory-fields report is still running.
ORDER = {ReportCategory.lookup: 0, ReportCategory.mandatory: 1, ReportCategory.validation: 2}

# How a client is opened for a report run. A seam the worker's tests replace;
# nothing else dials a pod with the long timeout.
Dial = Callable[[reports.RunRequest, float], OracleClient]


def dial(run: reports.RunRequest, read_seconds: float) -> OracleClient:
    return OracleClient(run.base_url, run.username, run.password, read_seconds=read_seconds)


# ------------------------------------------------------------ starting one
def reports_to_run(
    db: Session,
    *,
    report_ids: Sequence[int] | None = None,
    categories: Sequence[ReportCategory] | None = None,
    chosen_by_pod: Sequence[int] | None = None,
) -> list[Report]:
    """The reports a batch will run, lookups before mandatory fields.

    Named reports are taken as given. Otherwise every report in the asked-for
    categories is taken, which is what "load this pod's reference data" means
    and why the two categories arrive together.

    Either way the pod's own choice is the outer bound. A pod is given the
    reports it loads from (`pod_reports`), and "every lookup and mandatory
    fields report" means every one of those, not every one in a library
    shared with every other customer. Naming a report the pod was not given
    is refused rather than quietly run: the dialog cannot offer it, so a
    request for it did not come from somebody looking at the pod.
    """
    allowed = None if chosen_by_pod is None else set(chosen_by_pod)
    query = select(Report)
    if report_ids is not None:
        query = query.where(Report.id.in_(report_ids))
    elif categories:
        query = query.where(Report.category.in_(categories))
    if allowed is not None:
        query = query.where(Report.id.in_(allowed))
    found = list(db.scalars(query))
    if report_ids is not None:
        asked = set(report_ids)
        missing = asked - {r.id for r in found}
        if missing:
            # Told apart, because they are different mistakes: one report is
            # gone from the library, the other was never this pod's to run.
            gone = missing - set(db.scalars(select(Report.id).where(Report.id.in_(missing))))
            if gone:
                raise ReportError(f"No such report: {', '.join(str(m) for m in sorted(gone))}")
            raise ReportError(
                "Not among this pod's reports: "
                f"{', '.join(str(m) for m in sorted(missing))}. Add it to the pod first."
            )
    return sorted(found, key=lambda r: (ORDER.get(r.category, 9), r.name.lower()))


def start(
    db: Session,
    pod: Pod,
    to_run: Sequence[Report],
    by: str,
    *,
    kind: LoadKind = LoadKind.load,
    now: datetime | None = None,
) -> ReferenceLoad:
    """Queues a batch. The worker picks it up; nothing runs here.

    A pod that cannot be reached at all is refused now rather than queued and
    failed a moment later, so the person sees why while they are still
    looking at the button they pressed.
    """
    if not to_run:
        raise ReportError("There are no reports to load. Add one to the Report Library first.")
    problem = reports.pod_problem(pod)
    if problem:
        raise ReportError(problem)
    running = db.scalar(
        select(ReferenceLoad.id).where(
            ReferenceLoad.pod_id == pod.id,
            ReferenceLoad.status.in_([LoadStatus.queued, LoadStatus.in_progress]),
        )
    )
    if running:
        raise ReportError(
            f"{pod.name} is already loading reference data (load {running}). "
            "Wait for it to finish, or cancel it first."
        )
    moment = now or utcnow()
    load = ReferenceLoad(
        pod_id=pod.id,
        kind=kind,
        status=LoadStatus.queued,
        started_by=by,
        started_at=moment,
        next_poll_at=moment,
    )
    db.add(load)
    db.flush()
    for position, report in enumerate(to_run):
        # The table is settled now, so the batch can be shown with the names
        # it will fill before a single report has run.
        db.add(
            ReferenceLoadItem(
                load_id=load.id,
                report_id=report.id,
                report_name=report.name,
                category=str(report.category),
                table_name=reports.ensure_table(db, report),
                position=position,
                status=ItemStatus.queued,
            )
        )
    db.flush()
    db.refresh(load)
    return load


def retry(db: Session, load: ReferenceLoad, now: datetime | None = None) -> ReferenceLoad:
    """Puts the reports that failed back on the queue, leaving the ones that
    worked alone: a batch is retried as a unit without paying for it twice."""
    again = [i for i in load.items if i.status in (ItemStatus.failed, ItemStatus.cancelled)]
    if not again:
        raise ReportError("Every report in this load worked; there is nothing to retry.")
    moment = now or utcnow()
    for item in again:
        item.status, item.error = ItemStatus.queued, ""
        item.started_at = item.finished_at = None
        item.rows = 0
    load.status, load.error = LoadStatus.queued, ""
    load.finished_at, load.next_poll_at, load.attempts = None, moment, 0
    db.flush()
    return load


def cancel(db: Session, load: ReferenceLoad, now: datetime | None = None) -> ReferenceLoad:
    """Stops a batch. A report already in flight is left to finish - the pod
    is running it either way - but nothing after it is started."""
    if load.status in (LoadStatus.succeeded, LoadStatus.failed, LoadStatus.cancelled):
        raise ReportError("This load has already finished.")
    for item in load.items:
        if item.status is ItemStatus.queued:
            item.status, item.finished_at = ItemStatus.cancelled, now or utcnow()
    load.next_poll_at = None
    _settle(load, now or utcnow())
    if load.status not in (LoadStatus.succeeded, LoadStatus.completed_with_errors):
        load.status = LoadStatus.cancelled
        load.finished_at = now or utcnow()
    db.flush()
    return load


def latest(db: Session, pod_id: int, kind: LoadKind = LoadKind.load) -> ReferenceLoad | None:
    """The batch a pod's page should show: the one running, or the last one."""
    return db.scalar(
        select(ReferenceLoad)
        .where(ReferenceLoad.pod_id == pod_id, ReferenceLoad.kind == kind)
        .order_by(ReferenceLoad.started_at.desc(), ReferenceLoad.id.desc())
        .limit(1)
    )


# --------------------------------------------------------------- the queue
def claim_due(db: Session, now: datetime) -> ReferenceLoad | None:
    query = (
        select(ReferenceLoad)
        .where(
            ReferenceLoad.status.in_([LoadStatus.queued, LoadStatus.in_progress]),
            ReferenceLoad.next_poll_at.is_not(None),
            ReferenceLoad.next_poll_at <= now,
        )
        .order_by(ReferenceLoad.next_poll_at, ReferenceLoad.id)
        .limit(1)
    )
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    return db.scalar(query)


@dataclass(frozen=True)
class Claim:
    """One report, claimed and ready to run with no session held open."""

    load_id: int
    item_id: int
    kind: LoadKind
    pod_id: int
    batch_at: datetime
    by: str
    report_id: int
    request: reports.RunRequest


def _settle(load: ReferenceLoad, now: datetime) -> bool:
    """Finishes the batch if no report is left to run. True when it finished."""
    states = [i.status for i in load.items]
    if any(s in (ItemStatus.queued, ItemStatus.running) for s in states):
        return False
    done = sum(1 for s in states if s is ItemStatus.succeeded)
    if done == len(states):
        load.status = LoadStatus.succeeded
    elif done:
        load.status = LoadStatus.completed_with_errors
    elif any(s is ItemStatus.cancelled for s in states):
        load.status = LoadStatus.cancelled
    else:
        load.status = LoadStatus.failed
    load.finished_at, load.next_poll_at = now, None
    return True


def _reclaim(load: ReferenceLoad, now: datetime, lease: timedelta) -> None:
    """A report left Running by a worker that was killed: put it back once,
    then show it as failed rather than letting the batch spin."""
    for item in load.items:
        if item.status is not ItemStatus.running:
            continue
        # SQLite hands timestamps back without a zone; `now` always has one.
        began = aware(item.started_at)
        if began and now - began < lease:
            continue
        load.attempts += 1
        if load.attempts >= ATTEMPTS_ALLOWED:
            item.status, item.finished_at = ItemStatus.failed, now
            item.error = (
                "Charlie stopped while this report was running. It was tried "
                f"{load.attempts} times; run it again when the pod is quieter."
            )
        else:
            item.status, item.started_at = ItemStatus.queued, None


def _claim(db: Session, settings: Settings, now: datetime) -> Claim | None:
    """Transaction one: take the next report of a due batch and lease it."""
    load = claim_due(db, now)
    if load is None:
        return None
    lease = timedelta(seconds=settings.report_timeout_seconds) + GRACE
    _reclaim(load, now, lease)
    nxt = next((i for i in load.items if i.status is ItemStatus.queued), None)
    if nxt is None:
        # Nothing left to run: either it just finished, or another worker
        # holds the report that is still in flight.
        if not _settle(load, now):
            load.next_poll_at = now + lease
        return None

    pod = db.get(Pod, load.pod_id)
    report = db.get(Report, nxt.report_id)
    if pod is None or report is None:
        nxt.status, nxt.finished_at = ItemStatus.failed, now
        nxt.error = "The report or the pod was deleted before this load reached it."
        _settle(load, now)
        return None
    try:
        password = reports.password_for(settings, pod)
    except ReportError as err:
        # The pod lost its password or its Test since the batch was queued:
        # the whole batch is done for, not just this report.
        for item in load.items:
            if item.status is ItemStatus.queued:
                item.status, item.finished_at, item.error = ItemStatus.failed, now, str(err)
        load.error = str(err)
        _settle(load, now)
        return None

    nxt.status, nxt.started_at = ItemStatus.running, now
    nxt.table_name = reports.ensure_table(db, report)
    load.status = LoadStatus.in_progress
    # Leased: nothing else touches this batch until the report's deadline has
    # passed, so two workers never run its reports against the pod at once.
    load.next_poll_at = now + lease
    return Claim(
        load_id=load.id,
        item_id=nxt.id,
        kind=load.kind,
        pod_id=pod.id,
        batch_at=load.started_at,
        by=load.started_by,
        report_id=report.id,
        request=reports.request_for(pod, report, password),
    )


def _finish(
    db: Session,
    claim: Claim,
    now: datetime,
    fitted: reports.Fitted | None,
    error: str,
) -> None:
    """Transaction three: keep what came back and move the batch on."""
    load = db.get(ReferenceLoad, claim.load_id)
    item = db.get(ReferenceLoadItem, claim.item_id)
    if load is None or item is None:  # the batch was deleted while it ran
        return
    item.finished_at = now
    if fitted is None:
        item.status, item.error = ItemStatus.failed, error
    elif claim.kind is LoadKind.try_:
        # A try keeps no rows, only the shape and the first of them to show.
        report = db.get(Report, claim.report_id)
        if report is not None:
            reports.remember(report, fitted)
        columns = fitted.columns
        item.preview = {
            "table": fitted.table.name,
            "columns": fitted.stored(),
            "rows": [
                ["" if r[c] is None else str(r[c]) for c in columns]
                for r in fitted.rows[:PREVIEW_ROWS]
            ],
            "total": len(fitted.rows),
        }
        item.status, item.rows, item.table_name = (
            ItemStatus.succeeded,
            len(fitted.rows),
            fitted.table.name,
        )
    else:
        report = db.get(Report, claim.report_id)
        if report is None:
            item.status = ItemStatus.failed
            item.error = "The report was deleted while it was running."
        else:
            row = reports.store(
                db,
                claim.pod_id,
                report,
                fitted,
                claim.by,
                load_id=claim.load_id,
                batch_at=claim.batch_at,
            )
            item.status, item.rows, item.table_name = (
                ItemStatus.succeeded,
                row.row_count,
                row.table_name,
            )
    if not _settle(load, now):
        load.next_poll_at = now  # the next report is due at once


def advance_one(
    maker: sessionmaker[Session],
    settings: Settings,
    open_with: Dial = dial,
    now: datetime | None = None,
) -> bool:
    """Runs the next due report, in the three transactions described above.
    True when one was run, so the worker knows whether it did any work."""
    moment = now or utcnow()
    with maker() as db:
        claim = _claim(db, settings, moment)
        db.commit()
    if claim is None:
        return False

    fitted: reports.Fitted | None = None
    error = ""
    try:
        fitted = reports.run_now(
            claim.request, lambda: open_with(claim.request, settings.report_timeout_seconds)
        )
    except ReportError as err:
        error = str(err)
    except Exception as err:  # a bug here must not strand the batch as Running
        log.exception("reference load %s: unexpected error", claim.load_id)
        error = f"Charlie hit an unexpected error running this report ({type(err).__name__})."

    with maker() as db:
        _finish(db, claim, now or utcnow(), fitted, error)
        db.commit()
    return True


def progress(load: ReferenceLoad) -> tuple[int, int]:
    """How many of the batch's reports have finished, and how many there are."""
    done = sum(
        1
        for i in load.items
        if i.status in (ItemStatus.succeeded, ItemStatus.failed, ItemStatus.cancelled)
    )
    return done, len(load.items)


def rows_loaded(db: Session, load_id: int) -> int:
    return int(
        db.scalar(
            select(func.coalesce(func.sum(ReferenceLoadItem.rows), 0)).where(
                ReferenceLoadItem.load_id == load_id,
                ReferenceLoadItem.status == ItemStatus.succeeded,
            )
        )
        or 0
    )
