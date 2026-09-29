"""Pushing a business object's stored .dat into its pod (plan §5.1 steps 2-5).

`start` checks every gate and queues an upload. The worker (charlie.workers)
calls `advance`, which moves one upload on by one step and returns:

    ucm     uploadFile        -> content_id    (retried: 3 tries, 2 s and 8 s apart)
    submit  createFileDataSet -> request_id    (never retried: see below)
    import  poll the data set until the import finishes
    load    poll until Oracle has loaded it    (every 5 s for a minute, then 30 s)

Each step's result is saved before the next one starts, so a restarted worker
carries on and never repeats a completed step. The one gap: if a worker dies
after UCM answered but before the ContentId was saved, the file is sent to
UCM again (a spare copy there, never a second load).

A submission is never retried: if createFileDataSet times out or answers 5xx,
Oracle may have created the data set anyway, and retrying could load the
file twice. The upload fails and says to check the pod.

Before anything is sent, the gates are checked again: pushing may have been
turned off, or the pod's password cleared, while the upload waited.
"""

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import (
    FINISHED,
    ApiCall,
    DatFile,
    Pod,
    PodEnv,
    PodStatus,
    Upload,
    UploadPhase,
    UploadStatus,
    Workspace,
)
from charlie.models.base import utcnow
from charlie.oracle import hdl
from charlie.oracle.client import OracleClient
from charlie.services import dat_files, files, secrets

Connect = Callable[[Pod, str], OracleClient]

MAX_TRIES = 3
RETRY_AFTER = (timedelta(seconds=2), timedelta(seconds=8))
FAST_POLL = timedelta(seconds=5)
SLOW_POLL = timedelta(seconds=30)
FAST_FOR = timedelta(seconds=60)
WATCH_FOR = timedelta(hours=6)

LABELS = {
    UploadPhase.ucm: "Upload to UCM",
    UploadPhase.submit: "Submit the data set",
    UploadPhase.import_: "Import",
    UploadPhase.load: "Load",
    UploadPhase.done: "Load",
}


class Blocked(Exception):
    """Why a push cannot start (or be cancelled), in a sentence for the UI."""


def connect_to(pod: Pod, password: str) -> OracleClient:
    return OracleClient(pod.base_url, pod.service_account, password)


# ------------------------------------------------------------------ gates
def _pod_problem(settings: Settings, pod: Pod | None) -> str | None:
    if not settings.hdl_push_enabled:
        return "Pushing to pods is turned off on this server (HDL_PUSH_ENABLED)"
    if pod is None:
        return "The workspace's pod was removed"
    if pod.env is PodEnv.production and not settings.hdl_push_to_production:
        return f"Pushing to a Production pod is turned off (HDL_PUSH_TO_PRODUCTION): {pod.name}"
    if not pod.service_account or pod.secret is None:
        return f"Set {pod.name}'s service account and password first"
    if pod.status is not PodStatus.connected:
        return f"Test {pod.name} first: its last Test was not Connected"
    return None


def check(
    db: Session, settings: Settings, workspace: Workspace, bo_id: int
) -> tuple[str | None, DatFile | None]:
    """Why a push of this business object can't start now (None if it can),
    and the file it would send. The web asks this before offering Start."""
    pod = workspace.pod
    problem = _pod_problem(settings, pod)
    if problem:
        return problem, None
    dat = dat_files.latest(db, workspace.id, bo_id)
    if dat is None:
        return "Generate the .dat first", None
    stale = dat_files.stale_components(db, dat)
    if stale:
        return (
            f"{dat.file_name} is out of date ({', '.join(stale)} changed): generate it again",
            dat,
        )
    active = db.scalar(
        select(Upload.id).where(
            Upload.workspace_id == workspace.id,
            Upload.business_object_id == bo_id,
            Upload.pod_id == pod.id,
            Upload.status.in_([UploadStatus.queued, UploadStatus.in_progress]),
        )
    )
    if active:
        return f"{dat.file_name} is already being pushed to {pod.name}", dat
    return None, dat


def start(
    db: Session,
    settings: Settings,
    started_by: str,
    workspace: Workspace,
    bo_id: int,
    now: datetime | None = None,
) -> Upload:
    now = now or utcnow()
    problem, dat = check(db, settings, workspace, bo_id)
    if problem or dat is None:
        raise Blocked(problem or "Generate the .dat first")
    upload = Upload(
        workspace_id=workspace.id,
        business_object_id=bo_id,
        dat_file_id=dat.id,
        pod_id=workspace.pod.id,
        file_name=dat.file_name,
        status=UploadStatus.queued,
        phase=UploadPhase.ucm,
        content_id="",
        request_id="",
        records=dat.records,
        imported=0,
        loaded=0,
        errors=0,
        import_percent=0,
        load_percent=0,
        error="",
        started_by=started_by,
        started_at=now,
        phase_times={},
        next_poll_at=now,
        attempts=0,
    )
    db.add(upload)
    db.flush()
    return upload


def cancel(upload: Upload, by: str, now: datetime | None = None) -> None:
    """Only before the data set is submitted: after that the load is Oracle's."""
    if upload.status in FINISHED:
        raise Blocked(f"This upload has already finished ({upload.status.value})")
    if upload.request_id or upload.phase is not UploadPhase.ucm:
        raise Blocked("Oracle has already submitted this data set; it can't be cancelled here")
    upload.status, upload.error = UploadStatus.cancelled, f"Cancelled by {by}"
    upload.finished_at, upload.next_poll_at = now or utcnow(), None


# ------------------------------------------------------------- the steps
def _stamp(upload: Upload, key: str, now: datetime) -> None:
    upload.phase_times = {**(upload.phase_times or {}), key: now.isoformat()}


def _fail(upload: Upload, message: str, now: datetime) -> None:
    upload.status, upload.error = UploadStatus.failed, message
    upload.finished_at, upload.next_poll_at = now, None


def _recorder(db: Session, upload: Upload, now: datetime) -> hdl.Recorder:
    def record(method: str, path: str, status: int | None, summary: str, ms: int) -> None:
        db.add(
            ApiCall(
                upload_id=upload.id,
                pod_id=upload.pod_id,
                method=method,
                path=path,
                status=status,
                summary=summary,
                latency_ms=ms,
                at=now,
            )
        )

    return record


def advance(
    db: Session,
    settings: Settings,
    upload: Upload,
    connect: Connect = connect_to,
    now: datetime | None = None,
) -> None:
    """Moves one upload on by one step. The caller commits."""
    now = now or utcnow()
    if upload.status in FINISHED:
        return
    pod = db.get(Pod, upload.pod_id)
    label = LABELS[upload.phase]
    if upload.phase is UploadPhase.ucm:
        problem = _pod_problem(settings, pod)
        if problem:
            _fail(upload, f"{label}: {problem}", now)
            return
    if pod is None:
        _fail(upload, f"{label}: the pod was removed", now)
        return
    try:
        password = secrets.reveal(secrets.get_keyring(settings), pod)
    except secrets.SecretError as err:
        _fail(upload, f"{label}: cannot open the pod's password ({err})", now)
        return
    if password is None:
        _fail(upload, f"{label}: {pod.name} has no password", now)
        return

    record = _recorder(db, upload, now)
    upload.status = UploadStatus.in_progress
    with connect(pod, password) as client:
        if upload.phase is UploadPhase.ucm:
            _upload(db, upload, client, record, now)
        elif upload.phase is UploadPhase.submit:
            _submit(upload, client, record, now)
        else:
            _poll(upload, client, record, now)


def _upload(
    db: Session, upload: Upload, client: OracleClient, record: hdl.Recorder, now: datetime
) -> None:
    dat = db.get(DatFile, upload.dat_file_id)
    if dat is None:
        _fail(upload, "Upload to UCM: the .dat file is gone", now)
        return
    # What was checked at start must still hold when the bytes leave.
    stale = dat_files.stale_components(db, dat)
    if stale:
        _fail(
            upload,
            f"Upload to UCM: {dat.file_name} went out of date while queued "
            f"({', '.join(stale)} changed); generate it again",
            now,
        )
        return
    zipped = hdl.zip_dat(dat.file_name, files.path_of(dat.file_key).read_bytes())
    zip_name = dat.file_name.rsplit(".", 1)[0] + ".zip"
    try:
        content_id = hdl.upload_file(client, record, zip_name, zipped)
    except hdl.HdlError as err:
        upload.attempts += 1
        if err.retryable and upload.attempts < MAX_TRIES:
            upload.next_poll_at = now + RETRY_AFTER[upload.attempts - 1]
            return
        tried = f" (tried {upload.attempts} times)" if err.retryable else ""
        _fail(upload, f"Upload to UCM: {err}{tried}", now)
        return
    upload.content_id, upload.phase, upload.attempts = content_id, UploadPhase.submit, 0
    _stamp(upload, "ucm", now)
    upload.next_poll_at = now


def _submit(upload: Upload, client: OracleClient, record: hdl.Recorder, now: datetime) -> None:
    try:
        request_id = hdl.create_data_set(client, record, upload.content_id)
    except hdl.HdlError as err:
        if err.retryable:
            _fail(
                upload,
                f"Submit the data set: the pod did not confirm the submission ({err}). "
                "Check the pod's data sets before pushing again: it may have been created.",
                now,
            )
        else:
            _fail(upload, f"Submit the data set: {err}", now)
        return
    upload.request_id, upload.phase = request_id, UploadPhase.import_
    _stamp(upload, "submit", now)
    upload.next_poll_at = now + FAST_POLL


def _submitted_at(upload: Upload, fallback: datetime) -> datetime:
    stamp = (upload.phase_times or {}).get("submit")
    if not stamp:
        return fallback
    return dat_files.aware(datetime.fromisoformat(stamp)) or fallback


def _poll(upload: Upload, client: OracleClient, record: hdl.Recorder, now: datetime) -> None:
    submitted = _submitted_at(upload, now)
    watched = now - submitted
    if watched > WATCH_FOR:
        _fail(
            upload,
            f"Stopped watching after {WATCH_FOR.seconds // 3600 + WATCH_FOR.days * 24} h; "
            f"the data set may still finish in Oracle (RequestId {upload.request_id})",
            now,
        )
        return
    next_poll = now + (FAST_POLL if watched < FAST_FOR else SLOW_POLL)
    try:
        status = hdl.data_set_status(client, record, upload.request_id)
    except hdl.HdlError as err:
        if err.retryable:  # a blip: keep watching
            upload.next_poll_at = next_poll
            return
        _fail(upload, f"{LABELS[upload.phase]}: {err}", now)
        return

    upload.import_percent, upload.load_percent = status.import_percent, status.load_percent
    upload.imported = max(upload.imported, status.imported)
    upload.loaded, upload.errors = status.loaded, status.errors
    if upload.phase is UploadPhase.import_ and (
        status.import_percent >= 100 or status.load_percent > 0 or status.finished
    ):
        upload.phase = UploadPhase.load
        _stamp(upload, "import", now)
    if not status.finished:
        upload.next_poll_at = next_poll
        return
    upload.phase = UploadPhase.done
    _stamp(upload, "load", now)
    upload.finished_at, upload.next_poll_at = now, None
    if not status.errors:
        upload.status = UploadStatus.succeeded
    elif status.loaded:
        upload.status = UploadStatus.completed_with_errors
    else:
        upload.status = UploadStatus.failed
        upload.error = f"Load: every record was in error ({status.errors})"


# ------------------------------------------------------------ the snapshot
STEPS = [
    ("build", "Build the .dat file"),
    ("ucm", "Upload to UCM"),
    ("submit", "Submit the data set"),
    ("import", "Import"),
    ("load", "Load"),
]
ORDER = {"ucm": 1, "submit": 2, "import": 3, "load": 4, "done": 5}


def snapshot(upload: Upload) -> dict[str, Any]:
    """The upload as the console shows it: each step's state and the counts,
    in the shape the mockup's push dialog reads (server/uploads.py)."""
    times = upload.phase_times or {}
    at = ORDER[upload.phase.value]
    finished = upload.status in FINISHED
    started = dat_files.aware(upload.started_at)
    steps = []
    for index, (key, label) in enumerate(STEPS):
        if key == "build" or (index < at):
            state = "done"
        elif index == at and upload.status is UploadStatus.failed:
            state = "failed"
        elif finished:
            state = "skipped"
        elif index == at and upload.status is UploadStatus.in_progress:
            state = "running"
        else:
            state = "waiting"
        detail = {
            "build": f"{upload.file_name} · {upload.records} records",
            "ucm": f"ContentId {upload.content_id}" if upload.content_id else "",
            "submit": f"RequestId {upload.request_id}" if upload.request_id else "",
            "import": f"{upload.imported} of {upload.records} imported · {upload.import_percent}%",
            "load": f"{upload.loaded} loaded · {upload.errors} in error",
        }[key]
        if state == "failed":
            detail = upload.error
        steps.append(
            {
                "key": key,
                "label": label,
                "state": state,
                "finishedAt": started.isoformat() if key == "build" and started else times.get(key),
                "detail": detail,
            }
        )
    end = dat_files.aware(upload.finished_at)
    return {
        "status": upload.status.value,
        "phase": LABELS[upload.phase],
        "steps": steps,
        "counts": {
            "records": upload.records,
            "imported": upload.imported,
            "loaded": upload.loaded,
            "errors": upload.errors,
        },
        "durationSeconds": round((end - started).total_seconds(), 1) if end and started else None,
    }
