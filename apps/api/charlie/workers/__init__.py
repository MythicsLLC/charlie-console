"""The background worker (ADR 0008): pushes .dat files to pods and watches
them load, and runs BI Publisher reports. Run as its own Compose service:
`python -m charlie.workers`.

There are three queues, all tables. Each pass claims one due row at a time
(`SELECT ... FOR UPDATE SKIP LOCKED` on PostgreSQL, so several workers never
share one):

- `uploads` - advanced one step (charlie.services.push) per claim.
- `reference_loads` - one report of a batch run per claim
  (charlie.services.reference_loads). A report takes ten to fifteen minutes
  and that service holds no transaction while it waits, so a pass that runs
  one is a long pass; pushes wait behind it. Run `--scale worker=2` where
  both queues are busy at once.
- `customer_workbooks` - one tab of one Customer Data workbook per claim
  (charlie.services.customer_data), committed per tab so a restart resumes
  mid-workbook.
"""

import logging
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import Settings
from charlie.models import Upload, UploadStatus
from charlie.models.base import utcnow
from charlie.services import customer_data, push, reference_loads

log = logging.getLogger("charlie.workers")

# A pass stops after this many steps so one busy queue can't starve the loop.
STEPS_PER_PASS = 20
# An unexpected error (a bug, not the pod) waits this long before a retry,
# and fails the upload once it has happened this many times.
AFTER_A_CRASH = timedelta(minutes=1)
CRASHES_ALLOWED = 5


def claim_due(db: Session, now: datetime) -> Upload | None:
    query = (
        select(Upload)
        .where(
            Upload.status.in_([UploadStatus.queued, UploadStatus.in_progress]),
            Upload.next_poll_at <= now,
        )
        .order_by(Upload.next_poll_at, Upload.id)
        .limit(1)
    )
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    return db.scalar(query)


def _crashed(maker: sessionmaker[Session], upload_id: int, now: datetime) -> None:
    with maker() as db:
        upload = db.get(Upload, upload_id)
        if upload is None:
            return
        crashes = int((upload.phase_times or {}).get("crashes", 0)) + 1
        upload.phase_times = {**(upload.phase_times or {}), "crashes": crashes}
        if crashes > CRASHES_ALLOWED:
            upload.status = UploadStatus.failed
            upload.error = "Charlie hit an unexpected error pushing this file (see the worker log)"
            upload.finished_at, upload.next_poll_at = now, None
        else:
            upload.next_poll_at = now + AFTER_A_CRASH
        db.commit()


def run_once(
    maker: sessionmaker[Session],
    settings: Settings,
    connect: push.Connect = push.connect_to,
    now: datetime | None = None,
    dial: reference_loads.Dial = reference_loads.dial,
) -> int:
    """One pass of every queue. Returns how much work it did, so the loop
    knows whether to sleep."""
    return (
        push_once(maker, settings, connect, now)
        + reports_once(maker, settings, dial, now)
        + landing_once(maker, now)
    )


def landing_once(maker: sessionmaker[Session], now: datetime | None = None) -> int:
    """Lands one tab of one Customer Data workbook. One per pass: a tab is up
    to workbook.MAX_ROWS rows, so there is nothing to gain by staying in
    here, and returning lets a push that came in meanwhile be picked up."""
    try:
        return 1 if customer_data.land_one(maker, now) else 0
    except Exception:
        # land_one already reschedules the workbook it was landing; this only
        # catches a failure to reach the database at all.
        log.exception("customer data: unexpected error")
        return 0


def reports_once(
    maker: sessionmaker[Session],
    settings: Settings,
    dial: reference_loads.Dial = reference_loads.dial,
    now: datetime | None = None,
) -> int:
    """Runs one due report of one batch. At most one per pass: it takes ten
    to fifteen minutes, so there is nothing to gain by staying in here, and
    returning lets a push that came in meanwhile be picked up."""
    try:
        return 1 if reference_loads.advance_one(maker, settings, dial, now) else 0
    except Exception:
        # advance_one already fails the report it was running; this only
        # catches a failure to reach the database at all.
        log.exception("reference loads: unexpected error")
        return 0


def push_once(
    maker: sessionmaker[Session],
    settings: Settings,
    connect: push.Connect = push.connect_to,
    now: datetime | None = None,
) -> int:
    """Advances due uploads one step at a time, up to STEPS_PER_PASS steps: a
    step whose next one is due at once (upload, then submit) carries straight
    on. Returns how many steps it took."""
    advanced = 0
    while advanced < STEPS_PER_PASS:
        moment = now or utcnow()
        with maker() as db:
            upload = claim_due(db, moment)
            if upload is None:
                return advanced
            upload_id = upload.id
            try:
                push.advance(db, settings, upload, connect, now=moment)
                db.commit()
            except Exception:
                db.rollback()
                log.exception("upload %s: unexpected error", upload_id)
                _crashed(maker, upload_id, moment)
        advanced += 1
    return advanced
