"""Request and response models for Phase 3: runs, findings, rule SQL checks
and the Claude SQL assistant."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from charlie.models import AiModelCategory, CheckStatus, RunKind, RunStatus
from charlie.schemas import ApiModel

Effort = Literal["low", "medium", "high", "xhigh", "max"]
# A model id as Anthropic writes them: `claude-opus-5`, `claude-haiku-4-5`.
ModelId = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=3, max_length=80, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$"
    ),
]
ModelName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
ModelRole = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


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
    category: AiModelCategory
    effort: str
    max_tokens: int
    active: bool
    created_by: str
    created_at: datetime
    # Haiku takes no effort setting (and no adaptive thinking).
    supports_effort: bool = True


class AiModelIn(ApiModel):
    """A model an administrator is adding to the library."""

    name: ModelName
    model_id: ModelId
    role: ModelRole = ""
    category: AiModelCategory = AiModelCategory.writing
    effort: Effort = "medium"
    # Room to answer in. Thinking models need far more than a reply's worth.
    max_tokens: Annotated[int, Field(ge=256, le=64_000)] = 8_000


class AiModelPatch(ApiModel):
    name: ModelName | None = None
    model_id: ModelId | None = None
    role: ModelRole | None = None
    category: AiModelCategory | None = None
    effort: Effort | None = None
    max_tokens: Annotated[int, Field(ge=256, le=64_000)] | None = None
    # Only ever set: a model is deactivated by making another one active, so
    # the assistant cannot be switched off by accident.
    active: Literal[True] | None = None


class AiTryOut(ApiModel):
    """What a model answered when it was tried. Nothing is saved."""

    ok: bool
    model: str
    sql: str
    explanation: str
    ms: int
    usage: dict[str, int]
    error: str = ""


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


class NlpIn(ApiModel):
    component_id: int
    request: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=2000)]
    # How many times the model may be asked again with its own errors.
    rounds: Annotated[int, Field(ge=1, le=5)] = 4


class NlpRound(ApiModel):
    """One pass at the model: what it wrote, and what was wrong with it."""

    attempt: int
    model: str
    sql: str
    explanation: str
    ok: bool
    errors: list[str]
    # How many of the test rows it flagged once it ran; null if it never did.
    findings: int | None = None


class NlpDraft(ApiModel):
    """A rule written from English and run against test rows before it is
    offered. Nothing is saved: the tab hands it to the rule editor."""

    ok: bool
    sql: str
    explanation: str
    model: str
    rounds: list[NlpRound]
    verification: SqlVerdict
    # How many rows each table was given, so the findings count reads.
    test_rows: int


class AiDraft(ApiModel):
    sql: str
    explanation: str
    model: str
    rounds: int
    verification: SqlVerdict
