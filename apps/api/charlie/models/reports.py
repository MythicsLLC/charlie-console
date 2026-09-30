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
    catalog, the reference table its rows fill, and fixed parameters."""

    __tablename__ = "reports"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    catalog_path: Mapped[str] = mapped_column(String(500))
    category: Mapped[ReportCategory] = mapped_column(
        Enum(ReportCategory, name="report_category", values_callable=lambda e: [m.value for m in e])
    )
    attribute_format: Mapped[str] = mapped_column(String(8), default="xlsx", server_default="xlsx")
    # A custom report fills nothing: it is run and read, not staged.
    target_table: Mapped[str | None] = mapped_column(String(60), nullable=True)
    params: Mapped[dict[str, Any]] = mapped_column(Json, default=dict)
    created_by: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PodReferenceData(AppBase):
    """The rows a pod returned for one reference table; loading again replaces them."""

    __tablename__ = "pod_reference_data"

    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True)
    table_name: Mapped[str] = mapped_column(String(60), primary_key=True)
    report_id: Mapped[int | None] = mapped_column(
        ForeignKey("reports.id", ondelete="SET NULL"), nullable=True
    )
    rows: Mapped[list[Any]] = mapped_column(Json, default=list)  # [{column: value}]
    row_count: Mapped[int] = mapped_column(Integer, default=0)
    loaded_by: Mapped[str] = mapped_column(String(120))
    loaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
