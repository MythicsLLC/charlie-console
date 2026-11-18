"""Validation runs and their findings, and the Claude models the SQL
assistant can use (server PostgreSQL)."""

import enum
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    false,
)
from sqlalchemy import true as sa_true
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
    warned = "Warning"  # flagged records, but the rule does not stop the load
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
    # The rule's own three settings as they stood when it ran, so history
    # reads the same after someone edits the rule, and so the .dat is built
    # from what the run decided rather than from the library as it is now.
    severity: Mapped[str] = mapped_column(String(10), default="error", server_default="error")
    include_in_dat: Mapped[bool] = mapped_column(Boolean, default=True, server_default=sa_true())
    # One rendered reason per row in `sample`, same order.
    reasons: Mapped[list[Any]] = mapped_column(Json, default=list)
    # Every line_number this check flagged - not a sample. What the failed
    # records workbook is built from, so it holds the whole failure and not
    # the first fifty of it.
    flagged: Mapped[list[Any]] = mapped_column(Json, default=list)
    # Those of them kept out of the .dat, which is `flagged` when the rule
    # says its records must not load and empty when it does not. Kept apart
    # because the file is built from this one and must never be built from
    # the other.
    excluded: Mapped[list[Any]] = mapped_column(Json, default=list)
    # The rule's reason as it stood when it ran, which the workbook renders
    # against each flagged record. `reasons` above covers the sample only.
    reason: Mapped[str] = mapped_column(Text, default="", server_default="")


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
    # How many times this model may be asked again with its own errors when
    # it writes a rule. It belongs to the model and not to the person asking:
    # how many passes are worth paying for is a property of the model, and the
    # analyst describing a rule has no way to judge it. Exactly one model is
    # active, so the active one's number is the default everywhere.
    attempts: Mapped[int] = mapped_column(Integer, default=4, server_default="4")
    active: Mapped[bool] = mapped_column(Boolean, default=False)
    # Where the request goes and how it is shaped. Not an enum: a provider is
    # added by a release that can talk to it, and an enum would make that a
    # migration on every install.
    provider: Mapped[str] = mapped_column(
        String(20), default="anthropic", server_default="anthropic"
    )
    # Empty means the provider's own, so a gateway or a self-hosted endpoint
    # needs no code change.
    base_url: Mapped[str] = mapped_column(String(300), default="", server_default="")
    # Whatever a pasted curl carried besides the key.
    headers: Mapped[dict[str, Any]] = mapped_column(Json, default=dict, server_default="{}")
    created_by: Mapped[str] = mapped_column(String(120), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    secret: Mapped["AiModelSecret | None"] = relationship(
        cascade="all, delete-orphan", uselist=False, lazy="select"
    )

    @property
    def key_set(self) -> bool:
        return self.secret is not None


class AiSwitches(AppBase):
    """What the rule editor offers an author, kept where the models are kept.

    Two things stand between the assistant and the person writing a rule, and
    both were a constant compiled into the web build until now: describing a
    rule in plain English, which spends the active model's key on every
    attempt, and copying the brief for whichever assistant the author already
    has open, which spends nothing and reaches a model this server has never
    been told about. Those are different decisions, so they are two switches
    and not one, and both belong to the administrator who keeps the models
    rather than to whoever happens to build the console.

    One row, id 1: two switches are not a library, and a table that can hold
    two answers to the same question is a table somebody has to reconcile.
    Both start off, which is what the build they replace did.
    """

    __tablename__ = "ai_switches"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False, default=1)
    # The editor's NLP tab: describe the rule, and the active model writes it.
    nlp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Copy prompt: the brief for an assistant the author brought themselves.
    prompt_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    changed_by: Mapped[str] = mapped_column(String(120), default="", server_default="")
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AiModelSecret(AppBase):
    """A model's API key, sealed (charlie.services.secrets, ADR 0007).

    Its own table for the reason `PodSecret` carries: so that model rows, API
    models and audit snapshots never hold it. Written from the console and
    never read back to the browser.
    """

    __tablename__ = "ai_model_secrets"

    model_id: Mapped[int] = mapped_column(
        ForeignKey("ai_models.id", ondelete="CASCADE"), primary_key=True, autoincrement=False
    )
    key_version: Mapped[str] = mapped_column(String(20))
    nonce: Mapped[bytes] = mapped_column(LargeBinary(12))
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    set_by: Mapped[str] = mapped_column(String(120), default="")
    set_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
