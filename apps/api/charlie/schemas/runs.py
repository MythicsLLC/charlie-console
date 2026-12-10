"""Request and response models for Phase 3: runs, findings, rule SQL checks
and the Claude SQL assistant."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, SecretStr, StringConstraints, field_validator

from charlie.models import AiModelCategory, CheckStatus, RuleScope, RunKind, RunStatus
from charlie.schemas import ApiModel
from charlie.schemas.core import RuleBind
from charlie.services import llm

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
    severity: str
    include_in_dat: bool
    # One per row of `sample`, in the same order; empty when the rule carries
    # no reason.
    reasons: list[str]
    # How many records this check keeps out of the .dat. The line numbers
    # themselves are the run's own business and are not sent to the browser,
    # so the stored list arrives here as its length.
    excluded: int = 0

    @field_validator("excluded", mode="before")
    @classmethod
    def _how_many(cls, value: object) -> object:
        return len(value) if isinstance(value, list) else value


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
    # Findings from rules that do not stop the load, and records the
    # validation keeps out of the .dat: both are counted over the whole run,
    # because that is how the Validate step reports them.
    warnings: int = 0
    excluded: int = 0


class SqlIn(ApiModel):
    scope: RuleScope = RuleScope.component
    component_id: int | None = None
    business_object_id: int | None = None
    module_id: int | None = None
    sql: Annotated[str, StringConstraints(max_length=20_000)]
    # The bind variables the editor holds, so the SQL is read with its values
    # filled in - and laid out with the braces left where they were
    # (`charlie.services.binds`). An editor that sends none is checking SQL
    # with no parameters in it.
    binds: list[RuleBind] = Field(default_factory=list)


class SqlOut(ApiModel):
    """SQL handed back to the editor, laid out as the checker reads it."""

    sql: str


class SqlVerdict(ApiModel):
    ok: bool
    errors: list[str]
    warnings: list[str]
    tables: list[str]
    # For a rule that reaches past one component: how many components are in
    # its reach, and which of them its columns actually fit. Empty for a
    # component rule, which fits the one it was written for by construction.
    reach: int = 0
    fits: list[str] = Field(default_factory=list)
    # The columns the SQL returns, which are the only ones a reason can fill
    # in. Empty when the query does not say - a `SELECT *`, or an expression
    # with no alias - and the editor then has nothing to offer rather than
    # something to mislead with.
    outputs: list[str] = Field(default_factory=list)


class SchemaColumnOut(ApiModel):
    name: str
    # The name as a rule has to write it: quoted, unless PostgreSQL would
    # read it back unquoted as itself (`rule_schema.sql_name`). A column is
    # named after its attribute, so this is `"PersonNumber"` far more often
    # than not, and the editor shows this spelling rather than the bare name.
    sql_name: str = ""
    type: str
    note: str = ""
    # "template" for a column the HDL template brings, "flex" for a
    # descriptive flexfield slot, "load" for the console's own bookkeeping,
    # "data" for a reference table's. The editor groups by it, and shows the
    # template's own columns first.
    kind: str = "template"
    attribute: str = ""
    required: bool = False
    key: bool = False


class SchemaTableOut(ApiModel):
    name: str
    # The table as a rule has to name it, quotes and all.
    sql_name: str = ""
    # The component whose table this is, where it is one: the editor reads
    # the catalog it already holds to say which, rather than being told the
    # same path twice.
    component_id: int | None = None
    description: str
    reference: bool = False
    columns: list[SchemaColumnOut] = Field(default_factory=list)
    # Whether the pod behind the chosen workspace has this reference table's
    # data, and what it holds. Three states, not two: null is "nobody named a
    # workspace, so this was not asked", which has to read differently from
    # "asked, and the pod has nothing" - a run skips a rule reading an
    # unloaded reference table whole (`charlie.services.validation`), and
    # saying so about a pod nobody chose would be a false alarm.
    loaded: bool | None = None
    loaded_at: datetime | None = None
    row_count: int = 0
    # The report that fills it, so "not loaded" can name what to go and load.
    report: str = ""


class RuleSchemaOut(ApiModel):
    component_id: int | None = None
    scope: RuleScope = RuleScope.component
    business_object_id: int | None = None
    module_id: int | None = None
    staging_table: str
    # And as a rule has to write it: `"PersonName"`.
    staging_table_sql: str = ""
    # The tables a rule here may read, in the order to show them: the rows
    # being validated first, then the reference tables. DDL is what a model
    # is given (`rule_schema.render_ddl`); a person is given the columns.
    tables: list[SchemaTableOut] = Field(default_factory=list)
    # The component's attributes, as a reason names them: the editor offers
    # these to insert, and the library refuses a reason that names anything
    # else (`charlie.services.reasons`).
    attributes: list[str] = Field(default_factory=list)
    # One table per component the rule reaches, each under its own name. For
    # one component that is its table; wider, it is every table the rule
    # could run against, which `tables` cannot say - there the rule names
    # `staging` and the columns are the reach's between them.
    component_tables: list[SchemaTableOut] = Field(default_factory=list)
    # Where the flexfield slots are named from, and how many tables were left
    # out of `component_tables` because the reach is bigger than the cap.
    workspace_id: int | None = None
    # The pod that workspace loads into, named because the reference data a
    # lookup rule reads is that pod's and not the workspace's: an author
    # choosing a workspace is choosing which instance's permitted values the
    # rule will be checked against, and should be told which one that is.
    # Null until a workspace is chosen.
    pod_id: int | None = None
    pod_name: str = ""
    more_tables: int = 0
    # These same tables as a brief to hand another assistant: what a rule has
    # to be, and the schema as DDL (`charlie.services.assistant.for_hand`).
    # The editor's Copy prompt button is a copy of this and nothing more - the
    # words are the server's, so what somebody's ChatGPT is told and what the
    # built-in assistant is told cannot drift apart.
    prompt: str = ""


# ------------------------------------------------------------ the assistant
class AiModelOut(ApiModel):
    id: int
    name: str
    model_id: str
    role: str
    category: AiModelCategory
    effort: str
    max_tokens: int
    attempts: int
    active: bool
    created_by: str
    created_at: datetime
    # Where its requests go. Empty base_url means the provider's own.
    provider: str = "anthropic"
    base_url: str = ""
    headers: dict[str, str] = Field(default_factory=dict)
    # Whether a key is stored, never the key.
    key_set: bool = False
    # Haiku takes no effort setting (and no adaptive thinking).
    supports_effort: bool = True


Provider = Literal["anthropic", "openai", "gemini"]


def _headers(value: dict[str, str] | None) -> dict[str, str] | None:
    """Refused here, so a model carrying a metadata service's header is never
    saved. `llm.check_headers` says why."""
    if value is None:
        return None
    return llm.check_headers(value)


def _base_url(value: str | None) -> str | None:
    """Refused here rather than at the request, so a model that cannot work
    is never saved. `llm.check_base_url` says why."""
    if value is None:
        return None
    return llm.check_base_url(value)


class AiModelIn(ApiModel):
    """A model an administrator is adding to the library."""

    name: ModelName
    model_id: ModelId
    role: ModelRole = ""
    category: AiModelCategory = AiModelCategory.writing
    effort: Effort = "medium"
    # Room to answer in. Thinking models need far more than a reply's worth.
    max_tokens: Annotated[int, Field(ge=256, le=64_000)] = 8_000
    # Passes at a rule before it gives up (`AiModel.attempts`).
    attempts: Annotated[int, Field(ge=1, le=5)] = 4
    provider: Provider = "anthropic"
    base_url: Annotated[str, Field(max_length=300)] = ""
    headers: dict[str, str] = Field(default_factory=dict)
    # SecretStr: a refused value is shown as ********** in validation errors,
    # and a dump for the audit trail carries the mask rather than the key.
    api_key: SecretStr | None = None

    _check_base_url = field_validator("base_url")(_base_url)
    _check_headers = field_validator("headers")(_headers)


class CurlIn(ApiModel):
    command: Annotated[str, Field(min_length=1, max_length=20_000)]


class CurlOut(ApiModel):
    """A pasted curl, as the model form takes it.

    `api_key` comes back once, to be put straight into the form's key box and
    sent on with the model; it is never stored by this call.
    """

    provider: str
    base_url: str
    model_id: str
    max_tokens: int
    api_key: str
    headers: dict[str, str]
    # What it filled in, so the console can say so rather than leaving an
    # administrator to guess which boxes it touched.
    found: list[str]


class AiModelPatch(ApiModel):
    name: ModelName | None = None
    model_id: ModelId | None = None
    role: ModelRole | None = None
    category: AiModelCategory | None = None
    effort: Effort | None = None
    max_tokens: Annotated[int, Field(ge=256, le=64_000)] | None = None
    attempts: Annotated[int, Field(ge=1, le=5)] | None = None
    provider: Provider | None = None
    base_url: Annotated[str, Field(max_length=300)] | None = None
    headers: dict[str, str] | None = None
    # Sent to set or replace the key; never sent back.
    api_key: SecretStr | None = None

    _check_base_url = field_validator("base_url")(_base_url)
    _check_headers = field_validator("headers")(_headers)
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
    # What the rule editor offers (`AiSwitches`). Both default to off, so a
    # console built before they existed reads an answer it understands.
    nlp_enabled: bool = False
    prompt_enabled: bool = False


class AiSwitchesIn(ApiModel):
    """Turning one of the editor's two offers on or off.

    Both optional and both unset by default: the page sends the switch that
    was pressed, and a body that says nothing about the other leaves it
    exactly as it was.
    """

    nlp_enabled: bool | None = None
    prompt_enabled: bool | None = None


class AiIn(ApiModel):
    component_id: int
    request: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=2000)]


class NlpIn(ApiModel):
    component_id: int
    request: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=2000)]
    # How many times the model may be asked again with its own errors.
    # Unset, which is how the rule editor sends it, means the active model's
    # own `attempts`: it is a property of the model, not of the request.
    rounds: Annotated[int, Field(ge=1, le=5)] | None = None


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
