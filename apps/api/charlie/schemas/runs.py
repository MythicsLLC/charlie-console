"""Request and response models for Phase 3: runs, findings, rule SQL checks
and the Claude SQL assistant."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import StringConstraints

from charlie.models import CheckStatus, RunKind, RunStatus
from charlie.schemas import ApiModel

Effort = Literal["low", "medium", "high", "xhigh", "max"]


class CheckOut(ApiModel):
    name: str
    status: CheckStatus
    rule_id: int | None
    findings: int
    message: str
    sql: str
    columns: list[str]
    sample: list[list[str]]


class RunSummary(ApiModel):
    id: int
    workspace_id: int
    workspace_name: str = ""
    component_id: int
    component_name: str = ""
    kind: RunKind
    status: RunStatus
    records: int
    findings: int
    executed_by: str
    started_at: datetime
    finished_at: datetime | None


class RunOut(RunSummary):
    results: list[CheckOut]


class SqlIn(ApiModel):
    component_id: int
    sql: Annotated[str, StringConstraints(max_length=20_000)]


class SqlVerdict(ApiModel):
    ok: bool
    errors: list[str]
    warnings: list[str]
    tables: list[str]


class RuleSchemaOut(ApiModel):
    component_id: int
    staging_table: str
    ddl: str


# ------------------------------------------------------------ the assistant
class AiModelOut(ApiModel):
    id: int
    name: str
    model_id: str
    role: str
    effort: str
    max_tokens: int
    active: bool
    # Haiku takes no effort setting (and no adaptive thinking).
    supports_effort: bool = True


class AiModelPatch(ApiModel):
    effort: Effort | None = None
    active: Literal[True] | None = None


class AiStatus(ApiModel):
    configured: bool
    api_key_set: bool
    note: str
    last_error: str
    active_model: str
    requests_per_hour: int


class AiIn(ApiModel):
    component_id: int
    request: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=2000)]


class AiDraft(ApiModel):
    sql: str
    explanation: str
    model: str
    rounds: int
    verification: SqlVerdict
