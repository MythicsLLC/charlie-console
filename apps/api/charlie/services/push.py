"""Pushing a business object's stored .dat into its pod (plan §5.1 steps 2-5).

`start` checks every gate, opens the load's archive and queues an upload. The
worker (charlie.workers) calls `advance`, which moves one upload on by one
step and returns:

    ucm     uploadFile        -> content_id    (retried: 3 tries, 2 s and 8 s apart)
    submit  createFileDataSet -> request_id    (never retried: see below)
    import  poll the data set until the import finishes
    load    poll until Oracle has loaded it    (every 5 s for a minute, then 30 s)
    report  ask Oracle what it made of the file, and wipe

Each step's result is saved before the next one starts, so a restarted worker
carries on and never repeats a completed step. The one gap: if a worker dies
after UCM answered but before the ContentId was saved, the file is sent to
UCM again (a spare copy there, never a second load).

A submission is never retried: if createFileDataSet times out or answers 5xx,
Oracle may have created the data set anyway, and retrying could load the
file twice. The upload fails and says to check the pod.

Before anything is sent, the gates are checked again: pushing may have been
turned off, or the pod's password cleared, while the upload waited.

A push asks Oracle for one of two things (`Upload.file_action`). IMPORT_AND_LOAD
is the sequence above. IMPORT_ONLY stops after `import`: the file is in the
pod's staging tables, Oracle has said what it makes of every line, and nothing
has reached anybody's records - so the report step still runs, and the wipe
does not. `load_now` puts such an upload back at `load` for one more call
(`submit`, with "LOAD"), and from there it finishes like any other push. The
file is never sent twice: the load is a second submission against the data set
the import already made.

The last step is the one that has no effect on the pod. Oracle's messages for
the data set are kept as rows and as the load's error report, and then the
customer's records
are taken out of this server's database (`charlie.services.wipe`): they are in
the pod now, and the three files in the archive are what anyone needs
afterwards. Two things follow from the order. The report is asked for before
the wipe, so a pod that will not answer costs the report and not the records;
and the wipe happens whatever the data set's verdict, because a file Oracle
has finished with has been loaded, in error or not. A push that never got that
far - one that failed at UCM, or was cancelled - wipes nothing: Oracle never
saw those records, and they are still the workspace's to work on.
"""

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import (
    FINISHED,
    ApiCall,
    CatalogBusinessObject,
    DatFile,
    LoadArchive,
    Pod,
    PodEnv,
    PodStatus,
    Upload,
    UploadAction,
    UploadPhase,
    UploadStatus,
    Workspace,
    WorkspaceComponent,
)
from charlie.models.base import utcnow
from charlie.oracle import hdl
from charlie.oracle.client import OracleClient
from charlie.services import (
    archive,
    audit,
    customer_data,
    dat_files,
    error_report,
    files,
    secrets,
    wipe,
)

Connect = Callable[[Pod, str], OracleClient]

MAX_TRIES = 3
RETRY_AFTER = (timedelta(seconds=2), timedelta(seconds=8))
FAST_POLL = timedelta(seconds=5)
SLOW_POLL = timedelta(seconds=30)
FAST_FOR = timedelta(seconds=60)
WATCH_FOR = timedelta(hours=6)
# How long a data set may go on not being there after Oracle accepted it.
#
# `createFileDataSet` answers with a RequestId, and the first poll goes out
# five seconds later. A pod that has not yet made that data set readable
# answers 404 - empty, the way ADF REST answers for a row it cannot find -
# and a 404 is not retryable in general, so the push died at its first poll
# with "the pod answered 404" while Oracle may well have been loading the
# file. Oracle documents no delay here and no wait to observe, so this is a
# tolerance rather than a documented figure: long enough for a busy pod to
# catch up, short enough that a 404 which is really a refusal is said out
# loud while somebody is still watching.
UNSEEN_FOR = timedelta(minutes=2)
# What a 404 means once it has outlasted that. Oracle answers one for a data
# set that is not there and, by every account, for one this account may not
# read; the privilege is the likelier of the two when the submission itself
# was accepted a moment earlier.
NOT_OURS = (
    "Oracle took the submission and then would not return the data set. The service "
    "account usually needs the 'Use REST Service - Data Load Data Sets' role hierarchy "
    "to read a data set back, as well as the privilege that let it submit one. Check "
    "the data set in the pod before pushing again: it may be loading."
)

LABELS = {
    UploadPhase.ucm: "Upload to UCM",
    UploadPhase.submit: "Submit the data set",
    UploadPhase.import_: "Import",
    UploadPhase.load: "Load",
    UploadPhase.report: "Error report",
    # Still "Load" once it is over: this is the phase the console names in a
    # line ("Stopped at Load"), and a push can only stop at the load - the
    # report step never fails one.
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
    file_action: UploadAction = UploadAction.import_and_load,
) -> Upload:
    """Queue a push of this business object's .dat to its pod.

    `file_action` is what Oracle is asked to do with the file: load it, or
    only import it and say what it makes of it. The gates are the same either
    way - an import writes into the customer's pod as surely as a load does,
    even though it stops short of their records.
    """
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
        file_action=file_action,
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
    # Opened now, while which workbook the rows came from is still a fact
    # about the workspace rather than something to reconstruct.
    archive.open_for(db, upload, dat, started_by)
    return upload


def _loaded(upload: Upload) -> bool:
    """Whether this push's records reached the application, or only the pod's
    staging tables.

    What decides the wipe, the verdict, and what the Load step says. An
    import-and-load push loads by definition. An import-only one loads only
    once its load has been submitted, and the stamp is what records that.
    """
    return upload.file_action is UploadAction.import_and_load or "submit_load" in (
        upload.phase_times or {}
    )


def _load_to_submit(upload: Upload) -> bool:
    """A data set that has been asked to load, and not yet been told to.

    Only an import-only push can be at `load` with the load still to ask for:
    an import-and-load submission asked for it when it created the data set,
    so once that import is through the load is Oracle's to get on with. An
    import-only push stops at the import, and `load_now` puts it back at
    `load` for the one call that asks for the load itself.
    """
    return (
        upload.phase is UploadPhase.load
        and upload.file_action is UploadAction.import_only
        and "submit_load" not in (upload.phase_times or {})
    )


def can_load(upload: Upload) -> bool:
    """Whether the console may offer to load this data set now.

    An import-only push that finished, made a data set, and got at least one
    line of the file into it. Nothing imported is nothing to load; a push
    cancelled before it submitted never made a data set at all.
    """
    return (
        upload.file_action is UploadAction.import_only
        and not _loaded(upload)
        and upload.status in FINISHED
        and upload.status is not UploadStatus.cancelled
        and bool(upload.request_id)
        and upload.imported > 0
    )


def load_now(db: Session, settings: Settings, upload: Upload, now: datetime | None = None) -> None:
    """Load a data set the pod imported and did not load.

    The second half of an import-only push, on the push's own row: the pod
    already has the file, so nothing is sent again and the data set keeps the
    RequestId, the archive and the messages it already has. The report step
    runs again when the load is through and writes the later account of the
    same data set over the import's.

    `file_action` is left as it was. It says what the submission asked for,
    which is what the pod's own data set says too; what this adds is the
    `submit_load` stamp, and that is what the wipe and the verdict read.
    """
    now = now or utcnow()
    if not can_load(upload):
        if _loaded(upload):
            raise Blocked("This data set has already been asked to load")
        if upload.status not in FINISHED:
            raise Blocked("Wait for the import to finish first")
        if not upload.request_id or upload.status is UploadStatus.cancelled:
            raise Blocked("This push never made a data set in the pod, so there is none to load")
        raise Blocked(
            "Oracle imported no line of this file, so there is nothing to load. "
            "The error report says what it made of each line."
        )
    problem = _pod_problem(settings, db.get(Pod, upload.pod_id))
    if problem:
        raise Blocked(problem)
    upload.status, upload.error = UploadStatus.in_progress, ""
    upload.phase, upload.attempts = UploadPhase.load, 0
    upload.finished_at, upload.next_poll_at = None, now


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


def _unreachable(db: Session, upload: Upload, why: str, now: datetime, label: str) -> None:
    """The pod cannot be reached at all - no password, or none that opens.

    A failure everywhere but the last step: at `report` the file has already
    loaded, and a load that happened must not be recorded as a push that
    failed because nobody could ask Oracle about it afterwards. The upload
    finishes with the verdict the data set earned and the archive says why
    there is no report.
    """
    if upload.phase is UploadPhase.report:
        kept = archive.of(db, upload.id)
        if kept is not None:
            archive.no_report(kept, f"{label}: {why}", now)
        _finish(db, upload, now)
        return
    _fail(upload, f"{label}: {why}", now)


def _recorder(db: Session, upload: Upload, now: datetime) -> hdl.Recorder:
    def record(
        method: str,
        path: str,
        status: int | None,
        summary: str,
        ms: int,
        answer: hdl.Answer | None,
    ) -> None:
        db.add(
            ApiCall(
                upload_id=upload.id,
                pod_id=upload.pod_id,
                method=method,
                path=path,
                status=status,
                summary=summary,
                response=answer.text if answer else "",
                response_bytes=answer.size if answer else 0,
                content_type=answer.content_type if answer else "",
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
    if upload.phase is UploadPhase.ucm or _load_to_submit(upload):
        # The two steps that ask the pod to do something, rather than ask it
        # how it is getting on: pushing may have been turned off, or the pod's
        # password cleared, since the file was imported.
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
        _unreachable(db, upload, f"cannot open the pod's password ({err})", now, label)
        return
    if password is None:
        _unreachable(db, upload, f"{pod.name} has no password", now, label)
        return

    record = _recorder(db, upload, now)
    upload.status = UploadStatus.in_progress
    with connect(pod, password) as client:
        if upload.phase is UploadPhase.ucm:
            _upload(db, upload, client, record, now)
        elif upload.phase is UploadPhase.submit:
            _submit(upload, client, record, now)
        elif upload.phase is UploadPhase.report:
            _report(db, upload, client, record, now)
        elif _load_to_submit(upload):
            _submit_load(upload, client, record, now)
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
        request_id = hdl.create_data_set(
            client, record, upload.content_id, upload.file_action.value
        )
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


def _submit_load(upload: Upload, client: OracleClient, record: hdl.Recorder, now: datetime) -> None:
    """Ask the pod to load the data set it already imported.

    Never retried, for the reason the first submission never is: Oracle may
    have taken it and failed to say so in time, and asking twice could load
    the file twice. The stamp goes on the moment Oracle accepts it, so a
    worker that dies on the next line does not ask again.
    """
    try:
        hdl.submit_load(client, record, upload.request_id)
    except hdl.HdlError as err:
        if err.retryable:
            _fail(
                upload,
                f"Load: the pod did not confirm the load ({err}). Check the data set in the "
                "pod before asking for it again: it may have been submitted.",
                now,
            )
        else:
            _fail(upload, f"Load: {err}", now)
        return
    _stamp(upload, "submit_load", now)
    upload.attempts = 0
    upload.next_poll_at = now + FAST_POLL


def _submitted_at(upload: Upload, fallback: datetime) -> datetime:
    """When the wait now being watched began.

    The load's own submission when there has been one. An import-only data
    set can be read, thought about and loaded days after it was imported, and
    timing the load's six hours from the import would give up on it before
    its first poll and report a load that never had a chance to fail.
    """
    times = upload.phase_times or {}
    stamp = times.get("submit_load") or times.get("submit")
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
        if err.status == 404:
            # Not "no such data set" until Oracle has had a moment to make it
            # one. Until then this is the file being accepted and not yet
            # readable, which is a wait, not a failure - and failing here
            # tells somebody a load failed while the pod is still loading it.
            if watched <= UNSEEN_FOR:
                upload.next_poll_at = next_poll
                return
            waited = int(watched.total_seconds())
            _fail(
                upload,
                f"{LABELS[upload.phase]}: the pod answered 404 for RequestId "
                f"{upload.request_id} for {waited} s. {NOT_OURS}",
                now,
            )
            return
        _fail(upload, f"{LABELS[upload.phase]}: {err}", now)
        return

    upload.import_percent, upload.load_percent = status.import_percent, status.load_percent
    upload.imported = max(upload.imported, status.imported)
    upload.loaded, upload.errors = status.loaded, status.errors
    if upload.phase is UploadPhase.import_ and (
        status.import_percent >= 100 or status.load_percent > 0 or status.finished
    ):
        _stamp(upload, "import", now)
        if upload.file_action is UploadAction.import_only:
            # An import-only push is over when the import is: the data set is
            # in the pod's staging tables and Oracle was asked for nothing
            # more. Its own status code is not a finished one - it is waiting
            # to be loaded, not done - so the import's 100% is what ends the
            # push, and waiting for a finished code would watch it for six
            # hours and then call it a failure.
            #
            # The report step still runs. What Oracle made of each line is
            # the whole reason for importing without loading.
            upload.phase, upload.attempts = UploadPhase.report, 0
            upload.next_poll_at = now
            return
        upload.phase = UploadPhase.load
    if not status.finished:
        upload.next_poll_at = next_poll
        return
    # Oracle has finished with the file. The verdict is not recorded yet: it
    # is a FINISHED status, and `advance` stops at those, so the report step
    # below would never run. `_finish` records it when the push is really over.
    _stamp(upload, "load", now)
    upload.phase, upload.attempts = UploadPhase.report, 0
    upload.next_poll_at = now


# ------------------------------------------------- the report, and the wipe
def _report(
    db: Session, upload: Upload, client: OracleClient, record: hdl.Recorder, now: datetime
) -> None:
    """Oracle's messages for the data set, as this load's error report.

    The load is over by now, so nothing here can fail it. A pod that will not
    answer is retried like any other call and then given up on: the archive
    says why there is no report, and the push finishes either way.
    """
    kept = archive.of(db, upload.id)
    try:
        messages, truncated = hdl.data_set_messages(client, record, upload.request_id)
    except hdl.HdlError as err:
        upload.attempts += 1
        if err.retryable and upload.attempts < MAX_TRIES:
            upload.next_poll_at = now + RETRY_AFTER[upload.attempts - 1]
            return
        tried = f" (tried {upload.attempts} times)" if err.retryable else ""
        if kept is not None:
            archive.no_report(kept, f"Oracle's messages could not be read: {err}{tried}", now)
        _finish(db, upload, now)
        return

    bo = db.get(CatalogBusinessObject, upload.business_object_id)
    name = bo.name if bo else "Load"
    # The rows first, then the workbook built from the same list. They are
    # kept whether or not there is an archive to name the file on: what
    # Oracle said is worth having even when the file is not.
    archive.keep_messages(db, upload.id, messages)
    report = error_report.build(
        messages, business_object=name, request_id=upload.request_id, truncated=truncated
    )
    if kept is not None:
        archive.keep_report(
            db, kept, report, business_object=name, request_id=upload.request_id, now=now
        )
    _finish(db, upload, now)


def _verdict(upload: Upload) -> tuple[UploadStatus, str]:
    """What the data set came to, from the counts the last poll recorded.

    Which stage it died at matters to whoever reads it: a file Oracle would
    not even import is a file problem - the .dat's own shape, its METADATA
    line, a column the object does not have - and a file that imported and
    then would not load is a data problem. Saying "Load" for both sent
    people looking in the wrong place.
    """
    if not _loaded(upload):
        # An import-only push: nothing was loaded and nothing was meant to be,
        # so the verdict is the import's alone. "Succeeded" here means the
        # file is in the pod's staging tables and Oracle found nothing wrong
        # with it - not that anybody's records have changed.
        if not upload.imported:
            return UploadStatus.failed, (
                f"Import: Oracle could not import any line of the file ({upload.errors} in "
                "error), so there is nothing to load. The error report says what it made "
                "of each line."
            )
        return (UploadStatus.completed_with_errors if upload.errors else UploadStatus.succeeded), ""
    if not upload.errors:
        return UploadStatus.succeeded, ""
    if upload.loaded:
        return UploadStatus.completed_with_errors, ""
    if not upload.imported:
        return UploadStatus.failed, (
            f"Import: Oracle could not import any line of the file ({upload.errors} in error), "
            "so nothing was loaded. The error report says what it made of each line."
        )
    return UploadStatus.failed, f"Load: every record was in error ({upload.errors})"


def _finish(db: Session, upload: Upload, now: datetime) -> None:
    """Record the verdict, and take the customer's records out of the database.

    The wipe is for records the pod now holds. An import-only push has put
    nothing in anybody's records - the file is in the staging tables, waiting
    to be loaded or thrown away - so the workspace keeps everything it has.
    That is what makes the import worth doing: the errors can be read, the
    workbook fixed and the .dat built again, which needs the rows.
    """
    upload.phase = UploadPhase.done
    _stamp(upload, "report", now)
    upload.status, upload.error = _verdict(upload)
    upload.finished_at, upload.next_poll_at = now, None
    if _loaded(upload):
        _wipe(db, upload, now)


def _components(db: Session, upload: Upload) -> list[int]:
    """The components whose records the pod now has: the ones in the file.

    Not the business object's components and not the workspace's. The wipe
    exists because the records have gone to the pod, so it reaches exactly
    what went. A component of another business object is somewhere in its own
    journey. A component this file left out - unvalidated, or deliberately
    not in this load (a0027) - keeps everything it has, which is what being
    left out was promised.

    The file's own list rather than the workspace as it now stands: that is
    what was sent. If the .dat row has gone, nothing here can speak for what
    was in it, and nothing is wiped.
    """
    dat = db.get(DatFile, upload.dat_file_id)
    if dat is None:
        return []
    in_workspace = set(
        db.scalars(
            select(WorkspaceComponent.component_id).where(
                WorkspaceComponent.workspace_id == upload.workspace_id
            )
        ).all()
    )
    return [int(c["id"]) for c in dat.components if int(c["id"]) in in_workspace]


def _wipe_logged_answers(db: Session, upload: Upload) -> None:
    """The bodies Oracle answered this load with, taken out when its records
    are.

    A load's answers quote the records it loaded - the messages name the line,
    the key and the person - so leaving them in `api_calls` would be a second
    copy of the customer's data outliving the wipe that was meant to take it.
    `response_bytes` stays, so the console can say the answer was here rather
    than show nothing and look broken.

    What survives a finished load is what was always meant to: its
    `LoadMessage` rows and its error report. Only a *finished* load comes
    through here, so a push that failed or was cancelled keeps every answer it
    got - which is the push someone is going to want to read.
    """
    db.execute(update(ApiCall).where(ApiCall.upload_id == upload.id).values(response=""))


def _wipe(db: Session, upload: Upload, now: datetime) -> None:
    """The second of the two events that take customer records out of the
    database (`charlie.services.wipe`). The records are in the pod; the files
    are in the archive; nothing of what this workspace decided is touched."""
    components = _components(db, upload)
    wiped = wipe.records(db, upload.workspace_id, components)
    _wipe_logged_answers(db, upload)
    kept = archive.of(db, upload.id)
    if kept is not None:
        archive.record_wipe(kept, wiped, now)
        # The workbook can still be in the landing queue: a push needs the
        # components in its file landed, not every tab of the workbook. The
        # wipe has just cleared the landing, which is what marks a tab as
        # still to do, so these tabs would land straight back into the tables
        # that were emptied. Only this load's components, and only the
        # workbook it was built from - a workbook uploaded while the push was
        # in flight is the next cycle's data.
        book = archive.current_workbook(db, upload.workspace_id, upload.business_object_id)
        if book is not None and book.file_key == kept.source_file_key:
            customer_data.already_loaded(db, book, components)
    audit.record(
        db,
        None,  # the worker, not a person: the trail says "system"
        "wipe customer data",
        "upload",
        upload.id,
        after={
            "workspace": upload.workspace_id,
            "businessObject": upload.business_object_id,
            "status": upload.status.value,
            **wiped.as_json(),
        },
    )


# ------------------------------------------------------------ the snapshot
STEPS = [
    ("build", "Build the .dat file"),
    ("ucm", "Upload to UCM"),
    ("submit", "Submit the data set"),
    ("import", "Import"),
    ("load", "Load"),
    ("report", "Error report"),
]
ORDER = {"ucm": 1, "submit": 2, "import": 3, "load": 4, "report": 5, "done": 6}


def snapshot(upload: Upload, kept: LoadArchive | None = None) -> dict[str, Any]:
    """The upload as the console shows it: each step's state and the counts,
    in the shape the mockup's push dialog reads (server/uploads.py).

    `kept` is the load's archive, for what the error report step has to say.
    Without it that step shows its state and no detail, which is what an
    upload from before the archive existed has to show anyway.
    """
    times = upload.phase_times or {}
    at = ORDER[upload.phase.value]
    finished = upload.status in FINISHED
    started = dat_files.aware(upload.started_at)
    # Whether the load is this push's business at all. An import-only push
    # that has not been asked to load has no Load step: it was never going to
    # have one, and marking it done because the push moved past it would say
    # the records are in the application.
    loading = _loaded(upload) or _load_to_submit(upload)
    steps = []
    for index, (key, label) in enumerate(STEPS):
        if key == "load" and not loading:
            state = "skipped" if at > index else "waiting"
        elif key == "build" or (index < at):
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
            "report": archive.report_summary(kept) if kept else "",
        }[key]
        if state == "failed":
            detail = upload.error
        elif key == "load" and not loading:
            detail = "Import only: the data set is in the pod, not loaded"
        elif state == "skipped":
            # A step the push never got to. Its own line is a reading of
            # counts that stayed at zero because nothing happened, and under a
            # greyed-out step "0 loaded · 0 in error" reads as a load that ran
            # and found nothing - or, on the last step, as an error report
            # that exists. Neither does. The step says what is true of it.
            detail = "Not reached"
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
    # `LABELS` reads `done` as "Load", so a finished push names the step it
    # stopped at. An import-only push never had one.
    phase = "Import" if upload.phase is UploadPhase.done and not loading else LABELS[upload.phase]
    return {
        "status": upload.status.value,
        "phase": phase,
        "fileAction": upload.file_action.value,
        "canLoad": can_load(upload),
        "steps": steps,
        "counts": {
            "records": upload.records,
            "imported": upload.imported,
            "loaded": upload.loaded,
            "errors": upload.errors,
        },
        "durationSeconds": round((end - started).total_seconds(), 1) if end and started else None,
    }
