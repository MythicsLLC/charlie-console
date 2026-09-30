"""BI Publisher reports (Phase 4.4) and the reference data each pod returned
for them (server PostgreSQL)."""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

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
