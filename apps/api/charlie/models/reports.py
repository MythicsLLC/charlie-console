"""BI Publisher reports (Phase 4.4), the reference data each pod returned for
them, and the batches the worker runs them in (server PostgreSQL)."""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Enum, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from charlie.models.base import AppBase, utcnow
from charlie.models.core import CatalogModule, Json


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
    # Which part of the HDL Library this report belongs to (Core HR, Absence,
    # Payroll). The catalog's module rather than a word typed here, so the
    # library and the reports cannot drift apart and a rename reaches both;
    # RESTRICT, as a module-scoped rule's is, so a module cannot be deleted
    # out from under the reports that name it.
    #
    # Nullable because every report that already exists has no module and
    # none can be invented for it: a report without one is shown and filtered
    # as exactly that, not quietly filed under the first module in the list.
    module_id: Mapped[int | None] = mapped_column(
        ForeignKey("catalog_modules.id", ondelete="RESTRICT"), index=True
    )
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

    # Joined, not lazy: the library lists every report with its module, and
    # one query for the list plus one per row is how a page gets slow quietly.
    module: Mapped["CatalogModule | None"] = relationship(lazy="joined")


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


class PodAttributeLookup(AppBase):
    """One permitted value the pod returned for one lookup.

    The lookup report holds two populations. `Manage Common Lookup` and
    `Manage Independent ValueSets` name the business object and component the
    attribute belongs to; the other fifteen `LOV_Type`s name neither and
    attach to an attribute by name alone, pod-wide (every component with a
    `Country` attribute takes the instance's country list). A blank `bo_name`
    is what tells the second kind from the first.

    Rows are also kept in `pod_reference_data` as the report returned them,
    which is what rules read. These are the same load, queryable: one lookup
    can hold 40 000 values and the popup searches and pages them in SQL.
    """

    __tablename__ = "pod_attribute_lookups"
    __table_args__ = (
        # The popup reads by lookup; resolving a cell reads by attribute name;
        # a reload replaces one report's rows.
        Index("ix_pod_attribute_lookups_pod_id_code_name", "pod_id", "code_name"),
        Index("ix_pod_attribute_lookups_pod_id_attribute_name", "pod_id", "attribute_name"),
        Index("ix_pod_attribute_lookups_pod_id_table_name", "pod_id", "table_name"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"))
    # The report's table, as `pod_reference_data` is keyed: loading a report
    # again replaces its own rows and leaves another report's alone.
    table_name: Mapped[str] = mapped_column(String(60), default="")
    lov_type: Mapped[str] = mapped_column(String(60), default="")
    bo_name: Mapped[str] = mapped_column(String(120), default="")
    component_name: Mapped[str] = mapped_column(String(120), default="")
    attribute_name: Mapped[str] = mapped_column(String(120), default="")
    code_name: Mapped[str] = mapped_column(String(120), default="")
    value: Mapped[str] = mapped_column(String(240), default="")
    meaning: Mapped[str] = mapped_column(String(240), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    # Y/N/A, blank on most rows; varchar not boolean, as a0017 recorded.
    enabled_flag: Mapped[str] = mapped_column(String(1), default="")
    # As returned: the report emits 0001/01/01, which is not a date.
    effective_date: Mapped[str] = mapped_column(String(20), default="")
    # Multi-valued in the data ("+AE,+KW"), so not a code.
    country: Mapped[str] = mapped_column(String(120), default="")
    dff_name: Mapped[str] = mapped_column(String(60), default="")
    # The batch that loaded it, so freshness reads the same as
    # pod_reference_data's: reports in one batch finish minutes apart.
    batch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PodAttributeMetadata(AppBase):
    """What the pod says about one attribute: whether it is required, its data
    type, and the user keys it takes.

    The mandatory-fields report's grain is one row per attribute *per user
    key* — up to 25 rows for one attribute — so it is collapsed to one row per
    business object, component and attribute here, which is what the workspace
    reads. An instance may disagree with itself across those rows: 123 triples
    in one customer's report disagree on `Required` and 29 on `Data Type`.
    Required wins on any Yes, because a false mandatory costs an analyst a
    glance and a missed one costs a failed load; the data type keeps the whole
    set so the disagreement can be shown rather than silently resolved.
    """

    __tablename__ = "pod_attribute_metadata"
    __table_args__ = (
        Index("ix_pod_attribute_metadata_pod_id_attribute_name", "pod_id", "attribute_name"),
    )

    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True)
    # In the key: two reports of this shape may both be loaded, and one must
    # not silently overwrite the other's view. Resolution takes the newest.
    table_name: Mapped[str] = mapped_column(String(60), primary_key=True)
    bo_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    component_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    attribute_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    required: Mapped[bool] = mapped_column(Boolean, default=False)
    data_type: Mapped[str] = mapped_column(String(20), default="")
    data_types: Mapped[list[Any]] = mapped_column(Json, default=list)
    data_type_ambiguous: Mapped[bool] = mapped_column(Boolean, default=False)
    user_key_names: Mapped[list[Any]] = mapped_column(Json, default=list)
    helper_text: Mapped[str] = mapped_column(String(240), default="")
    batch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
