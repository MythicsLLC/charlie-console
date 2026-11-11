"""Pushes of a business object's .dat into its pod (Phase 4.3), and every
call made to the pod while doing it (server PostgreSQL).

The uploads table is also the worker's queue (ADR 0008): a row is claimed
with SELECT ... FOR UPDATE SKIP LOCKED when its next_poll_at is due. Each
step's result (content_id, request_id) is saved before the next step starts,
so a restarted worker carries on where the last one stopped.

`LoadArchive` is what survives the load: the workbook that came in, the .dat
that went out and Oracle's error report, kept because the customer's records
themselves are taken out of the database once the load finishes
(`charlie.services.wipe`). `LoadMessage` is that report row by row, so what
Oracle said about one record can be read in the console instead of only in
the workbook.
"""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from charlie.models.base import AppBase, utcnow
from charlie.models.core import Json


class UploadStatus(enum.StrEnum):
    queued = "Queued"
    in_progress = "In progress"
    succeeded = "Succeeded"
    completed_with_errors = "Completed with errors"
    failed = "Failed"
    cancelled = "Cancelled"


FINISHED = (
    UploadStatus.succeeded,
    UploadStatus.completed_with_errors,
    UploadStatus.failed,
    UploadStatus.cancelled,
)


class UploadAction(enum.StrEnum):
    """What the push asked Oracle to do with the file: HDL's own `fileAction`.

    `IMPORT_AND_LOAD` imports the file into the pod's staging tables and loads
    it into the application, in one submission. `IMPORT_ONLY` stops at the
    staging tables: Oracle says what it makes of every line of the file and
    nothing reaches anybody's records. A data set left there can be loaded
    afterwards without sending the file again - a second submission against
    the same RequestId (`charlie.services.push.load_now`).

    Oracle's spellings, not this console's, because they are what goes in the
    body of `createFileDataSet` and what the Logs page shows.
    """

    import_and_load = "IMPORT_AND_LOAD"
    import_only = "IMPORT_ONLY"


class UploadPhase(enum.StrEnum):
    ucm = "ucm"  # sending the zip to UCM (uploadFile)
    submit = "submit"  # createFileDataSet
    import_ = "import"  # Oracle imports the file
    load = "load"  # Oracle loads the imported rows
    report = "report"  # Oracle's messages for the data set -> the error report
    done = "done"


class Upload(AppBase):
    __tablename__ = "uploads"

    id: Mapped[int] = mapped_column(primary_key=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="CASCADE"), index=True
    )
    dat_file_id: Mapped[int] = mapped_column(ForeignKey("dat_files.id", ondelete="CASCADE"))
    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), index=True)
    file_name: Mapped[str] = mapped_column(String(255))
    status: Mapped[UploadStatus] = mapped_column(
        Enum(UploadStatus, name="upload_status", values_callable=lambda e: [m.value for m in e]),
        default=UploadStatus.queued,
        index=True,
    )
    phase: Mapped[UploadPhase] = mapped_column(
        Enum(UploadPhase, name="upload_phase", values_callable=lambda e: [m.value for m in e]),
        default=UploadPhase.ucm,
    )
    # What this push asked Oracle to do with the file. It stays as it was
    # asked: an import-only push that is loaded afterwards is still a file
    # that was submitted IMPORT_ONLY, which is what the pod's data set says
    # too. Whether the load was then asked for is `phase_times["submit_load"]`
    # - the stamp that decides the wipe (`charlie.services.push`).
    file_action: Mapped[UploadAction] = mapped_column(
        Enum(UploadAction, name="upload_action", values_callable=lambda e: [m.value for m in e]),
        default=UploadAction.import_and_load,
        server_default=UploadAction.import_and_load.value,
    )
    content_id: Mapped[str] = mapped_column(String(120), default="")
    request_id: Mapped[str] = mapped_column(String(120), default="")
    records: Mapped[int] = mapped_column(Integer, default=0)
    imported: Mapped[int] = mapped_column(Integer, default=0)
    loaded: Mapped[int] = mapped_column(Integer, default=0)
    errors: Mapped[int] = mapped_column(Integer, default=0)
    import_percent: Mapped[int] = mapped_column(Integer, default=0)
    load_percent: Mapped[int] = mapped_column(Integer, default=0)
    # Why it failed, in a sentence (never a body or a credential).
    error: Mapped[str] = mapped_column(Text, default="")
    started_by: Mapped[str] = mapped_column(String(120))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # When each phase finished: {"ucm": iso, "submit": iso, ...}
    phase_times: Mapped[dict[str, Any]] = mapped_column(Json, default=dict)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The queue: when the worker should next look at it, and how many tries
    # the current call has had.
    next_poll_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)


class ApiCall(AppBase):
    """One request made to a pod, for the Logs page: method, path, status, a
    one-line summary, and what the pod answered.

    The answer is kept whole, because the summary is a reading of it and a
    reading is no use when the question is why Oracle said what it said. What
    is never kept is the request: the body sent to `uploadFile` is the
    customer's .dat in base64, and the Authorization header is the pod's
    password.

    `response` is the answer as text, cut at `hdl.RESPONSE_LIMIT`; `response_bytes`
    is how big it was before the cut, so the console can say that it cut it.
    An empty `response` with a `response_bytes` above zero is an answer that
    was here and has been taken out: a finished load wipes the customer's
    records (`charlie.services.push`), and the bodies that quoted them go the
    same way. What is left of a finished load is its `LoadMessage` rows and
    its error report.
    """

    __tablename__ = "api_calls"

    id: Mapped[int] = mapped_column(primary_key=True)
    upload_id: Mapped[int] = mapped_column(ForeignKey("uploads.id", ondelete="CASCADE"), index=True)
    pod_id: Mapped[int] = mapped_column(Integer)
    method: Mapped[str] = mapped_column(String(10))
    path: Mapped[str] = mapped_column(String(500))
    status: Mapped[int | None] = mapped_column(Integer)  # None: no answer
    summary: Mapped[str] = mapped_column(Text, default="")
    response: Mapped[str] = mapped_column(Text, default="")
    response_bytes: Mapped[int] = mapped_column(Integer, default=0)
    content_type: Mapped[str] = mapped_column(String(100), default="")
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class LoadArchive(AppBase):
    """What one load leaves behind once the workspace's copy of the customer's
    records is gone: the file that came in, the file that went out, and what
    Oracle said about it.

    A load is the second of the two events that take customer records out of
    the database (`charlie.services.wipe`). The records go, so the three files
    are what is left to answer "what did we send, and what came back" - and
    they are the only place that can answer it afterwards.

    The source workbook and the .dat are held by key, not by copy: nothing
    deletes either file, and a second copy of the customer's data on disk is
    the last thing this wants. The error report is this row's own file, built
    from Oracle's messages when the load finished.

    One row per upload, written when the push is queued and finished when the
    data set is. A field is empty when there was nothing to put in it: a
    business object pushed without a workbook has no source file, and a load
    whose messages could not be read has `report_error` instead of a report.
    """

    __tablename__ = "load_archives"

    upload_id: Mapped[int] = mapped_column(
        ForeignKey("uploads.id", ondelete="CASCADE"), primary_key=True, autoincrement=False
    )
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="CASCADE"), index=True
    )
    # The Customer Data workbook the rows came from, as it stood at the push.
    source_file_name: Mapped[str] = mapped_column(String(255), default="")
    source_file_key: Mapped[str] = mapped_column(String(255), default="")
    source_size: Mapped[int] = mapped_column(Integer, default=0)
    source_sha256: Mapped[str] = mapped_column(String(64), default="")
    source_uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    source_uploaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The .dat that was sent.
    dat_file_name: Mapped[str] = mapped_column(String(255), default="")
    dat_file_key: Mapped[str] = mapped_column(String(255), default="")
    dat_size: Mapped[int] = mapped_column(Integer, default=0)
    dat_sha256: Mapped[str] = mapped_column(String(64), default="")
    dat_records: Mapped[int] = mapped_column(Integer, default=0)
    # Oracle's messages for the data set, as a workbook.
    report_file_name: Mapped[str] = mapped_column(String(255), default="")
    report_file_key: Mapped[str] = mapped_column(String(255), default="")
    report_size: Mapped[int] = mapped_column(Integer, default=0)
    report_rows: Mapped[int] = mapped_column(Integer, default=0)
    report_errors: Mapped[int] = mapped_column(Integer, default=0)
    report_warnings: Mapped[int] = mapped_column(Integer, default=0)
    # Why there is no report, in a sentence. Never fails the load: the file
    # has loaded by the time this is asked for.
    report_error: Mapped[str] = mapped_column(Text, default="")
    report_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # What the wipe took, so the trail says the records went and how many.
    wiped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    wiped_rows: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str] = mapped_column(String(120), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class LoadMessage(AppBase):
    """One thing Oracle had to say about one line of the file.

    The same messages the error report workbook is built from, kept rather
    than thrown away once it is written. The workbook answers "send me what
    came back"; this answers "what went wrong with record 100024", which is
    the question somebody actually has, and it should not need Excel.

    Written once, when the load finishes, and never updated: this is what
    Oracle said, not a view of it. Capped at `hdl.MAX_MESSAGES` per upload,
    the same cap that applies to fetching them, and deleted with the upload.

    It holds the customer's own keys, so it is served to staff only, like
    the archived files.
    """

    __tablename__ = "load_messages"

    id: Mapped[int] = mapped_column(primary_key=True)
    upload_id: Mapped[int] = mapped_column(ForeignKey("uploads.id", ondelete="CASCADE"), index=True)
    # Oracle's own order: by .dat file, then by line. Kept so the console can
    # show them as the report does without sorting on text.
    position: Mapped[int] = mapped_column(Integer, default=0)
    dat_file: Mapped[str] = mapped_column(String(255), default="")
    business_object: Mapped[str] = mapped_column(String(120), default="")
    process: Mapped[str] = mapped_column(String(120), default="")
    line: Mapped[int] = mapped_column(Integer, default=0)
    user_key: Mapped[str] = mapped_column(String(400), default="")
    source_system_owner: Mapped[str] = mapped_column(String(120), default="")
    source_system_id: Mapped[str] = mapped_column(String(255), default="")
    # Oracle's MessageTypeCode as it sent it, for the reader, and what this
    # server makes of it, for the filter. The second is settled when the row
    # is written: the codes differ between releases, and a filter that has to
    # know all of them is a filter that quietly misses one.
    kind: Mapped[str] = mapped_column(String(40), default="")
    severity: Mapped[str] = mapped_column(String(10), default="info")  # error|warning|info
    text: Mapped[str] = mapped_column(Text, default="")
    details: Mapped[str] = mapped_column(Text, default="")
