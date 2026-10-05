"""Validation runs and their findings, and the Claude models the SQL
assistant can use (server PostgreSQL)."""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Enum, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from charlie.models.base import AppBase, utcnow
from charlie.models.core import Json


class RunKind(enum.StrEnum):
    validate = "validate"  # HDL checks + rules; a pass marks the component validated
    rules = "rules"  # the component's rules only


class RunStatus(enum.StrEnum):
    passed = "Passed"
    failed = "Failed"


class CheckStatus(enum.StrEnum):
    passed = "Passed"
    failed = "Failed"
    error = "Error"  # the SQL could not run
    skipped = "Skipped"  # e.g. needs reference data from the pod


class Run(AppBase):
    __tablename__ = "runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[RunKind] = mapped_column(Enum(RunKind, name="run_kind"))
    status: Mapped[RunStatus] = mapped_column(Enum(RunStatus, name="run_status"))
    records: Mapped[int] = mapped_column(Integer, default=0)
    findings: Mapped[int] = mapped_column(Integer, default=0)
    executed_by_id: Mapped[int | None] = mapped_column(Integer)
    executed_by: Mapped[str] = mapped_column(String(120), default="")
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    results: Mapped[list["RunResult"]] = relationship(
        cascade="all, delete-orphan", order_by="RunResult.position"
    )


class RunResult(AppBase):
    """One check within a run: a built-in HDL check or an attached rule."""

    __tablename__ = "run_results"

    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("runs.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    # The rule it came from; kept as a plain value so deleting a rule leaves
    # its history readable.
    rule_id: Mapped[int | None] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(200))
    status: Mapped[CheckStatus] = mapped_column(Enum(CheckStatus, name="check_status"))
    findings: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str] = mapped_column(Text, default="")
    sql: Mapped[str] = mapped_column(Text, default="")
    # Up to SANDBOX_ROW_CAP flagged rows, as text: the evidence behind a failure.
    columns: Mapped[list[Any]] = mapped_column(Json, default=list)
    sample: Mapped[list[Any]] = mapped_column(Json, default=list)


class AiModelCategory(enum.StrEnum):
    """What a model is kept for, and the tabs the library is filtered by."""

    writing = "writing"  # turning a requirement into SQL
    drafting = "drafting"  # quick, cheap first passes
    review = "review"  # complex, multi-table work


class AiModel(AppBase):
    """A Claude model the SQL assistant may use; exactly one is active.

    Administrators keep this list themselves, the way they keep the Report
    Library: Anthropic releases models faster than Charlie ships, so adding
    one must not need a migration.
    """

    __tablename__ = "ai_models"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    model_id: Mapped[str] = mapped_column(String(80), unique=True)
    role: Mapped[str] = mapped_column(String(200), default="")
    category: Mapped[AiModelCategory] = mapped_column(
        Enum(
            AiModelCategory,
            name="ai_model_category",
            values_callable=lambda e: [m.value for m in e],
        ),
        default=AiModelCategory.writing,
        server_default="writing",
    )
    effort: Mapped[str] = mapped_column(String(10), default="medium")
    max_tokens: Mapped[int] = mapped_column(Integer, default=8000)
    active: Mapped[bool] = mapped_column(Boolean, default=False)
    # Who added it and when, for the library's "Added" column. Rows the
    # a0004 migration seeded carry the build's own name.
    created_by: Mapped[str] = mapped_column(String(120), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
