"""Pushes of a business object's .dat into its pod (Phase 4.3), and every
call made to the pod while doing it (server PostgreSQL).

The uploads table is also the worker's queue (ADR 0008): a row is claimed
with SELECT ... FOR UPDATE SKIP LOCKED when its next_poll_at is due. Each
step's result (content_id, request_id) is saved before the next step starts,
so a restarted worker carries on where the last one stopped.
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


class UploadPhase(enum.StrEnum):
    ucm = "ucm"  # sending the zip to UCM (uploadFile)
    submit = "submit"  # createFileDataSet
    import_ = "import"  # Oracle imports the file
    load = "load"  # Oracle loads the imported rows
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
    """One request made to a pod, for the Logs page. Method, path, status and
    a one-line summary only: never a body, the file, or a credential."""

    __tablename__ = "api_calls"

    id: Mapped[int] = mapped_column(primary_key=True)
    upload_id: Mapped[int] = mapped_column(ForeignKey("uploads.id", ondelete="CASCADE"), index=True)
    pod_id: Mapped[int] = mapped_column(Integer)
    method: Mapped[str] = mapped_column(String(10))
    path: Mapped[str] = mapped_column(String(500))
    status: Mapped[int | None] = mapped_column(Integer)  # None: no answer
    summary: Mapped[str] = mapped_column(Text, default="")
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
