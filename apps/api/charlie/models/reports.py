"""BI Publisher reports (Phase 4.4), the reference data each pod returned for
them, and the batches the worker runs them in (server PostgreSQL)."""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from charlie.models.base import AppBase, utcnow
from charlie.models.core import Json


class ReportCategory(enum.StrEnum):
    lookup = "lookup"
    mandatory = "mandatory"
    validation = "validation"


class Report(AppBase):
    """A BI Publisher report in the Report Library: where it lives in the
    catalog, the table its rows land in, and fixed parameters.

    A report's columns are whatever the report returns, so each one gets a
    table of its own (`rpt_<report name>` unless an administrator names it).
    That name is what rules read and what `pod_reference_data` is keyed by, so
    it is kept here rather than derived wherever it is needed.
    """

    __tablename__ = "reports"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    catalog_path: Mapped[str] = mapped_column(String(500))
    category: Mapped[ReportCategory] = mapped_column(
        Enum(ReportCategory, name="report_category", values_callable=lambda e: [m.value for m in e])
    )
    attribute_format: Mapped[str] = mapped_column(String(8), default="xlsx", server_default="xlsx")
    # The table this report fills, and the name rules read it by. Nullable
    # only so that a build one release back can still add a report (plan §9):
    # nothing here leaves it unset, and `reports.table_of` names one for a row
    # that arrived without it.
    table_name: Mapped[str | None] = mapped_column(String(60), unique=True)
    # Written by the build before a0014, and read again if this release is
    # rolled back to it. Nothing here reads it.
    target_table: Mapped[str | None] = mapped_column(String(60))
    # [{"name", "type", "source"}] - the shape of the last run, empty until
    # the report has been tried or loaded once.
    columns: Mapped[list[Any]] = mapped_column(Json, default=list)
    columns_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    params: Mapped[dict[str, Any]] = mapped_column(Json, default=dict)
    created_by: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PodReferenceData(AppBase):
    """The rows a pod returned for one report's table; loading again replaces them."""

    __tablename__ = "pod_reference_data"

    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True)
    table_name: Mapped[str] = mapped_column(String(60), primary_key=True)
    report_id: Mapped[int | None] = mapped_column(
        ForeignKey("reports.id", ondelete="SET NULL"), nullable=True
    )
    # The shape these rows were stored in; the report may have been re-run
    # against a pod that returns different columns since.
    columns: Mapped[list[Any]] = mapped_column(Json, default=list)
    rows: Mapped[list[Any]] = mapped_column(Json, default=list)  # [{column: value}]
    row_count: Mapped[int] = mapped_column(Integer, default=0)
    loaded_by: Mapped[str] = mapped_column(String(120))
    loaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # The batch this came from, and the moment that batch was started. Reports
    # in one batch finish minutes apart, so `loaded_at` differs across them
    # while `batch_at` does not: tables sharing a `batch_at` are one load of
    # the pod, taken together, and that is what "in sync" means here. Null for
    # rows a build before a0015 wrote, which were loaded one report at a time.
    batch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    load_id: Mapped[int | None] = mapped_column(
        ForeignKey("reference_loads.id", ondelete="SET NULL")
    )


class LoadKind(enum.StrEnum):
    load = "load"  # keep the rows as the pod's reference data
    try_ = "try"  # an administrator trying a report: a preview, no rows kept


class LoadStatus(enum.StrEnum):
    queued = "Queued"
    in_progress = "In progress"
    succeeded = "Succeeded"
    completed_with_errors = "Completed with errors"  # some reports came back
    failed = "Failed"
    cancelled = "Cancelled"


LOAD_FINISHED = (
    LoadStatus.succeeded,
    LoadStatus.completed_with_errors,
    LoadStatus.failed,
    LoadStatus.cancelled,
)


class ItemStatus(enum.StrEnum):
    queued = "Queued"
    running = "Running"
    succeeded = "Succeeded"
    failed = "Failed"
    cancelled = "Cancelled"


class ReferenceLoad(AppBase):
    """One batch of report runs against a pod, and the worker's queue for them
    (ADR 0008, the pattern `uploads` set).

    A lookups or mandatory-fields report runs for ten to fifteen minutes, so a
    batch of them cannot run inside a request. A row is claimed with
    SELECT ... FOR UPDATE SKIP LOCKED when `next_poll_at` is due, one item is
    run, and that item's rows are committed before the next one starts: a
    worker restarted halfway through a batch carries on rather than running
    the finished reports again.

    The batch is what makes lookups and mandatory fields agree. Every row it
    writes is stamped with `started_at`, so the set a pod holds is one load
    taken at one moment even though it was written over half an hour.
    """

    __tablename__ = "reference_loads"

    id: Mapped[int] = mapped_column(primary_key=True)
    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), index=True)
    kind: Mapped[LoadKind] = mapped_column(
        Enum(LoadKind, name="reference_load_kind", values_callable=lambda e: [m.value for m in e]),
        default=LoadKind.load,
    )
    status: Mapped[LoadStatus] = mapped_column(
        Enum(
            LoadStatus, name="reference_load_status", values_callable=lambda e: [m.value for m in e]
        ),
        default=LoadStatus.queued,
        index=True,
    )
    # Why the batch as a whole could not run (a pod without a password). A
    # single report that failed says so on its own item instead.
    error: Mapped[str] = mapped_column(Text, default="")
    started_by: Mapped[str] = mapped_column(String(120))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The queue: when the worker should next look at it. None once finished.
    next_poll_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)

    items: Mapped[list["ReferenceLoadItem"]] = relationship(
        cascade="all, delete-orphan", order_by="ReferenceLoadItem.position", lazy="selectin"
    )


class ReferenceLoadItem(AppBase):
    """One report within a batch: how it went, and what it filled."""

    __tablename__ = "reference_load_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    load_id: Mapped[int] = mapped_column(
        ForeignKey("reference_loads.id", ondelete="CASCADE"), index=True
    )
    report_id: Mapped[int] = mapped_column(ForeignKey("reports.id", ondelete="CASCADE"))
    # Kept as the batch saw them, so a report renamed or deleted afterwards
    # does not rewrite the history of a load that already happened.
    report_name: Mapped[str] = mapped_column(String(120), default="")
    category: Mapped[str] = mapped_column(String(20), default="")
    table_name: Mapped[str] = mapped_column(String(60), default="")
    position: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[ItemStatus] = mapped_column(
        Enum(
            ItemStatus,
            name="reference_load_item_status",
            values_callable=lambda e: [m.value for m in e],
        ),
        default=ItemStatus.queued,
    )
    rows: Mapped[int] = mapped_column(Integer, default=0)
    # Why this report failed, in a sentence (never a body or a credential).
    error: Mapped[str] = mapped_column(Text, default="")
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # A try keeps its first rows here to show, and stores nothing else:
    # {"columns": [...], "rows": [[...]], "total": n}.
    preview: Mapped[dict[str, Any]] = mapped_column(Json, default=dict)
