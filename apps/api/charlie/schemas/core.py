"""Request and response models for Phase 1: pods, catalog, workspaces, users, rules."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BeforeValidator, Field, SecretStr, StringConstraints, model_validator

from charlie.models import PodEnv, PodStatus, Role, RuleScope, RuleSeverity, RuleStatus
from charlie.schemas import ApiModel
from charlie.services import reasons

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


def _clean(upper: bool = False) -> BeforeValidator:
    """Normalise before the pattern is checked (Pydantic checks it first)."""

    def clean(value: object) -> object:
        if isinstance(value, str):
            value = value.strip()
            return value.upper() if upper else value
        return value

    return BeforeValidator(clean)


# A pod's short code, e.g. ACME-UAT.
PodCode = Annotated[str, _clean(upper=True), StringConstraints(pattern=r"^[A-Z0-9-]{2,40}$")]


# ----------------------------------------------------------------------- pods
class FileSummary(ApiModel):
    file_name: str
    size: int
    uploaded_by: str
    uploaded_at: datetime


class PodOut(ApiModel):
    id: int
    name: str
    customer: str
    env: PodEnv
    base_url: str
    service_account: str
    # The password itself is never returned; only whether and when it was set.
    secret_set: bool
    secret_set_at: datetime | None = None
    secret_set_by: str = ""
    status: PodStatus
    checked_at: datetime | None
    check_detail: str = ""
    checked_by: str = ""
    misc_setup: dict[str, Any] | None = None
    misc_summary: str = ""
    workspace_count: int = 0
    transformation_file: FileSummary | None = None
    # Whether the caller may load lookups and mandatory fields from it.
    can_load: bool = False


class PodIn(ApiModel):
    name: PodCode
    customer: Name
    env: PodEnv = PodEnv.uat
    base_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
    service_account: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""


class PodSecretIn(ApiModel):
    # SecretStr: a refused value is shown as ********** in validation errors.
    password: SecretStr = Field(min_length=1, max_length=200)


class PodPatch(ApiModel):
    customer: Name | None = None
    env: PodEnv | None = None
    base_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    service_account: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None
    ) = None


# -------------------------------------------------------------------- catalog
class TemplateSummary(ApiModel):
    file_name: str
    attribute_count: int
    uploaded_at: datetime


class ComponentOut(ApiModel):
    id: int
    name: str
    mandatory: bool
    parent_id: int | None = None
    workspace_count: int = 0
    rule_count: int = 0
    attribute_count: int = 0
    template: TemplateSummary | None = None


class BusinessObjectOut(ApiModel):
    id: int
    name: str
    components: list[ComponentOut]


class ModuleOut(ApiModel):
    id: int
    name: str
    business_objects: list[BusinessObjectOut]


class CatalogNameIn(ApiModel):
    name: Name


class BusinessObjectPatch(ApiModel):
    name: Name | None = None
    # The module it belongs under. Sending a different one moves it there,
    # with everything under it.
    module_id: int | None = None


class ComponentIn(ApiModel):
    name: Name
    # A new component starts optional; it is marked mandatory deliberately.
    mandatory: bool = False
    parent_id: int | None = None


class ComponentPatch(ApiModel):
    name: Name | None = None
    mandatory: bool | None = None
    # Send null to un-nest; leave out to keep the current parent.
    parent_id: int | None = None
    # The business object it belongs under. Sending a different one moves it
    # there, with its sub-components, and un-nests it: a parent has to be in
    # the same business object.
    business_object_id: int | None = None


class ReorderIn(ApiModel):
    ids: list[int] = Field(min_length=1)


# ----------------------------------------------------------------- workspaces
class WorkspaceStorage(ApiModel):
    """The schema holding a workspace's staged rows, as an administrator sees
    it in the list (`charlie.services.staging`)."""

    schema_name: str
    tables: int
    rows: int


class WorkspaceOut(ApiModel):
    id: int
    name: str
    pod_id: int
    component_ids: list[int]
    member_ids: list[int]
    rule_count: int
    # How many rules hang off each component here (component id -> count).
    rules_by_component: dict[int, int] = Field(default_factory=dict)
    # What this customer's dates are written as, as the dropdown beside the
    # workbook upload offers it. Empty means nobody has said, and each date
    # column settles its own order from its values.
    date_format: str = ""
    created_at: datetime
    # Where this workspace's customer rows are held, and how much of it there
    # is. Filled for administrators only: inside a workspace a table is
    # `"PersonName"` and the schema is never shown, so the one place the
    # identifier belongs is the administrator's list of workspaces.
    storage: WorkspaceStorage | None = None


class WorkspaceIn(ApiModel):
    name: Name
    pod_id: int
    component_ids: list[int] = Field(min_length=1)
    member_ids: list[int] = Field(default_factory=list)
    clone_from: int | None = None


class WorkspacePatch(ApiModel):
    name: Name | None = None
    pod_id: int | None = None
    component_ids: list[int] | None = None
    member_ids: list[int] | None = None
    date_format: str | None = None


class WorkspaceSaved(WorkspaceOut):
    copied_rules: int = 0
    dropped_rules: int = 0
    # Components that left the workspace, and the staged rows that went with
    # them: the editor says so, because nothing else would.
    removed_components: int = 0
    dropped_rows: int = 0
    # Components that were asked for and not taken, by name: they have no
    # template in the HDL Library, so there is nothing for a workspace to
    # load (`charlie.routers.workspaces`).
    skipped_components: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------- users
class UserOut(ApiModel):
    id: int
    username: str
    display_name: str
    email: str | None
    role: Role
    active: bool
    sso_linked: bool
    workspace_ids: list[int]
    load_pod_ids: list[int]
    customer_pod_ids: list[int]


Username = Annotated[str, _clean(), StringConstraints(pattern=r"^[A-Za-z0-9._-]{2,32}$")]


class UserIn(ApiModel):
    username: Username
    email: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=320)]
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""
    role: Role = Role.analyst
    workspace_ids: list[int] = Field(default_factory=list)
    load_pod_ids: list[int] = Field(default_factory=list)
    customer_pod_ids: list[int] = Field(default_factory=list)


class UserPatch(ApiModel):
    display_name: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] | None
    ) = None
    role: Role | None = None
    active: bool | None = None
    workspace_ids: list[int] | None = None
    load_pod_ids: list[int] | None = None
    customer_pod_ids: list[int] | None = None


# ---------------------------------------------------------------------- rules
class RuleOut(ApiModel):
    id: int
    name: str
    description: str
    scope: RuleScope
    kind: str
    component_id: int | None
    business_object_id: int | None
    module_id: int | None = None
    sql: str
    severity: RuleSeverity
    include_in_dat: bool
    reason: str
    generated_by: str
    status: RuleStatus
    author_id: int | None
    author_name: str
    reviewed_by: str
    review_note: str
    # When it last passed a test, who ran it, and the workspace whose rows it
    # read - empty for a test against the empty tables its schema describes,
    # and for a rule nobody has tested since its SQL last changed.
    tested_at: datetime | None = None
    tested_by: str = ""
    tested_workspace_id: int | None = None
    tested_workspace_name: str = ""
    usage: int = 0
    updated_at: datetime


class RuleEventOut(ApiModel):
    """One thing that happened to a rule: tested, approved, sent back.

    Read out of the audit trail rather than kept a second time on the rule.
    The trail is where "who did what, when" already lives, and a copy of it
    would be a second answer to the same question; the rule itself carries
    only the last test, because that is what its standing depends on.
    """

    id: int
    at: datetime
    by: str
    action: str
    # What the trail recorded about it: the workspace a test read, the status
    # it moved to, the note a reviewer sent it back with. Empty where that
    # kind of event says nothing about them.
    workspace: str = ""
    status: str = ""
    note: str = ""


class RuleUsageOut(ApiModel):
    """Where a rule is attached: a row per component of a workspace.

    Scoped the way every other list is - an administrator sees every
    workspace, an analyst the ones they are a member of - so this can be
    shorter than the usage count beside it, which counts them all.
    """

    workspace_id: int
    workspace_name: str
    component_id: int
    component_name: str
    active: bool


# Free text in which `{AttributeName}` stands for that attribute's value in
# the flagged record (`charlie.services.reasons`).
Reason = Annotated[str, StringConstraints(strip_whitespace=True, max_length=reasons.LIMIT)]

# The scopes somebody writes a rule at. `common` is not among them: a built-in
# rule is generated, not written, and nothing can be moved to it.
WRITTEN_SCOPE = Literal[
    RuleScope.component,
    RuleScope.business_object,
    RuleScope.module,
    RuleScope.anywhere,
]


def _wanted(
    scope: RuleScope,
    component_id: int | None,
    business_object_id: int | None,
    module_id: int | None,
) -> tuple[str, int | None, str] | None:
    """The id this scope cannot do without, as the browser sends it.

    Named that way because the message is read by whoever is holding the
    request, not by whoever is holding the model. `global` wants nothing:
    every component is every component.
    """
    return {
        RuleScope.component: ("componentId", component_id, "a component"),
        RuleScope.business_object: ("businessObjectId", business_object_id, "a business object"),
        RuleScope.module: ("moduleId", module_id, "a module"),
    }.get(scope)


class RuleIn(ApiModel):
    name: Name
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    # How wide the rule reaches, and what it reaches: a component for
    # `component`, a business object for `business_object`, a module for
    # `module`, and nothing for `global`, which is every component. The
    # default is the only level there was before a0025.
    scope: WRITTEN_SCOPE = RuleScope.component
    component_id: int | None = None
    business_object_id: int | None = None
    module_id: int | None = None
    sql: Annotated[str, StringConstraints(max_length=20_000)]
    # "claude" when the SQL assistant wrote it (the library shows which).
    generated_by: Literal["manual", "claude"] = "manual"
    # What a finding means, what happens to the record, and what to tell the
    # analyst about it. Left unsaid, what happens to the record follows the
    # severity: an error rejects it, a warning keeps it. Say it to overrule
    # that - on an error, "flag these and load them anyway".
    severity: RuleSeverity = RuleSeverity.error
    include_in_dat: bool | None = None
    reason: Reason = ""

    @model_validator(mode="after")
    def _names_its_reach(self) -> "RuleIn":
        wanted = _wanted(self.scope, self.component_id, self.business_object_id, self.module_id)
        if wanted and wanted[1] is None:
            raise ValueError(f"A rule for {wanted[2]} has to say which one ({wanted[0]}).")
        return self


class RulePatch(ApiModel):
    name: Name | None = None
    description: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] | None
    ) = None
    sql: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    severity: RuleSeverity | None = None
    include_in_dat: bool | None = None
    reason: Reason | None = None
    # Where the rule is written for. Sending a scope moves it there, with the
    # id that scope needs; the SQL is verified against the new reach, and the
    # rule goes back to draft because what it was approved against is gone.
    scope: WRITTEN_SCOPE | None = None
    component_id: int | None = None
    business_object_id: int | None = None
    module_id: int | None = None

    @model_validator(mode="after")
    def _names_its_reach(self) -> "RulePatch":
        wanted = (
            _wanted(self.scope, self.component_id, self.business_object_id, self.module_id)
            if self.scope
            else None
        )
        if wanted and wanted[1] is None:
            raise ValueError(f"A rule for {wanted[2]} has to say which one ({wanted[0]}).")
        return self


class RuleTestIn(ApiModel):
    """Where to test a rule. Without a workspace the SQL is checked against
    the shape of the tables it names and nothing more. With one, it runs
    against that workspace's own rows."""

    workspace_id: int | None = None
    # Which component's rows, for a rule whose reach is wider than one.
    component_id: int | None = None


class SqlTrialIn(RuleTestIn):
    """The same, for SQL that is not a rule yet: the create dialog tries what
    has been typed before anybody saves it."""

    sql: str
    scope: RuleScope = RuleScope.component
    business_object_id: int | None = None
    module_id: int | None = None


class TrialOut(ApiModel):
    """What one trial said.

    Without a workspace, only the first four fields mean anything: the SQL
    was read against the tables it names, not run over rows.

    With one, `records` is what it read and `flagged` what the rule returned;
    `sample` holds the flagged records, capped, and `capped` says there were
    more. `transformed` is how many rows were transformed on the way in, for
    a component that had none staged - 0 when the rows were already there.
    """

    ok: bool
    errors: list[str]
    warnings: list[str] = Field(default_factory=list)
    tables: list[str]
    workspace_name: str = ""
    component: str = ""
    transformed: int = 0
    records: int = 0
    flagged: int = 0
    columns: list[str] = Field(default_factory=list)
    sample: list[list[str]] = Field(default_factory=list)
    capped: bool = False


class RuleCheck(TrialOut):
    status: RuleStatus


class ReviewIn(ApiModel):
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""


# ------------------------------------------------------------------- overview
class OverviewOut(ApiModel):
    workspaces: int
    pods: int
    pods_without_credentials: int
    rules: int
    rules_unused: int
    rules_awaiting_approval: int
    runs: int


# --------------------------------------------------- pods' miscellaneous setup
# What happens to a worker, in the four events a load is about. Which code an
# instance uses for each of them depends on the kind of assignment: an
# employee is hired by `HIRE` and a contingent worker added by `ADD_CWK`, and
# the same split runs through rehiring, terminating and transferring. So the
# codes are held per assignment type, and the types are the instance's own
# (`charlie.services.pod_attributes.assignment_types`).
MISC_GROUPS = ("hire", "rehire", "termination", "globalTransfer")
MISC_MAX_RULES = 20
# A pod has a handful of assignment types - four in a standard instance - and
# this is the cap on what one setup may carry, so a malformed body cannot
# write an unbounded map.
MISC_MAX_TYPES = 40
MISC_VERSION = 2


def _codes(value: list[str] | None) -> list[str]:
    codes: list[str] = []
    for raw in value or []:
        code = raw.strip().upper()
        if code and code not in codes:
            codes.append(code)
    return codes


class MiscRule(ApiModel):
    if_action_codes: list[str] = Field(default_factory=list)
    then: str = ""


class MiscMapping(ApiModel):
    rules: list[MiscRule] = Field(default_factory=list)
    # "else" is a keyword: the wire name is set explicitly.
    otherwise: str = Field(default="", alias="else")


class MiscSetupIn(ApiModel):
    """A pod's action codes, per assignment type, and the status mapping.

    `action_codes` is keyed by the assignment type the instance reports - `E`,
    `C` - and each holds the four events: `{"E": {"hire": ["HIRE"], ...}}`. A
    type the setup does not name has no codes; nothing falls back to anything,
    because a code that is right for an employee is wrong for a contingent
    worker and a quiet default is how the wrong one gets loaded.

    Version 1 held one set of codes for the whole pod (`{"hire": [...]}`) and
    is not accepted: the console asks for the types afresh rather than
    pretending the old codes belong to one of them.
    """

    version: int
    # Read as it arrives rather than typed into shape, so a body a version
    # behind is told the version is wrong - which it is - instead of being
    # told its codes are not a dictionary.
    action_codes: dict[str, Any] = Field(default_factory=dict)
    # Where the assignment types came from, when the instance's report does
    # not bind `AssignmentType` to a lookup and an administrator said which of
    # its lookups holds them. Empty when the pod answered for itself.
    assignment_type_lookup: str = ""
    status_mapping: MiscMapping = Field(default_factory=MiscMapping)

    @model_validator(mode="after")
    def _clean(self) -> "MiscSetupIn":
        if self.version != MISC_VERSION:
            raise ValueError(f"version must be {MISC_VERSION}")
        if len(self.status_mapping.rules) > MISC_MAX_RULES:
            raise ValueError(f"Use at most {MISC_MAX_RULES} rules")
        if len(self.action_codes) > MISC_MAX_TYPES:
            raise ValueError(f"Use at most {MISC_MAX_TYPES} assignment types")
        self.assignment_type_lookup = self.assignment_type_lookup.strip()
        by_type: dict[str, dict[str, list[str]]] = {}
        for raw, groups in self.action_codes.items():
            kind = raw.strip().upper()
            if not kind:
                raise ValueError("An assignment type needs a code")
            if not isinstance(groups, dict):
                raise ValueError(f"{kind} must hold the action codes for each event")
            by_type[kind] = {k: _codes(groups.get(k)) for k in MISC_GROUPS}
        self.action_codes = by_type
        rules = []
        for i, rule in enumerate(self.status_mapping.rules, start=1):
            codes, then = _codes(rule.if_action_codes), rule.then.strip()
            if not codes and not then:
                continue
            if not codes:
                raise ValueError(f"Rule {i} has a result value but no action codes")
            if not then:
                raise ValueError(f"Rule {i} has action codes but no result value")
            rules.append(MiscRule(if_action_codes=codes, then=then))
        self.status_mapping = MiscMapping(
            rules=rules, **{"else": self.status_mapping.otherwise.strip()}
        )
        return self


def misc_summary(setup: dict[str, Any] | None) -> str:
    """The line the pods list shows under a pod.

    A setup saved before the assignment types - version 1, one set of codes
    for the whole pod - counts no types, which is what it has: the codes it
    held said nothing about which kind of assignment they were for.
    """
    if not setup:
        return ""
    by_type = setup.get("actionCodes") or {}
    filled = sum(
        1
        for groups in by_type.values()
        if isinstance(groups, dict) and any(groups.get(k) for k in MISC_GROUPS)
    )
    rules = len(setup.get("statusMapping", {}).get("rules", []))
    other = setup.get("statusMapping", {}).get("else") or "not set"
    return (
        f"{filled} assignment {'type' if filled == 1 else 'types'} set · {rules} "
        f"{'rule' if rules == 1 else 'rules'} · else → {other}"
    )


class LookupCode(ApiModel):
    """One value the instance defines, as an author would write it."""

    value: str
    meaning: str = ""
    enabled: bool = True


class AssignmentTypesOut(ApiModel):
    """What a pod says about its assignment types, for the setup dialog.

    `lookup` is the one the codes came from - the instance's own name for it -
    and `chosen` says whether an administrator named it or the pod's report
    did. `lookups` is every lookup the pod holds, which is what the dialog
    offers when the report binds `AssignmentType` to none of them.
    """

    lookup: str = ""
    chosen: bool = False
    types: list[LookupCode] = Field(default_factory=list)
    lookups: list[str] = Field(default_factory=list)
    # The codes the instance holds for `ActionCode`, so the setup's boxes
    # offer what the pod has rather than what somebody remembers.
    action_codes: list[LookupCode] = Field(default_factory=list)
