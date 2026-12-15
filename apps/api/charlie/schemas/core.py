"""Request and response models for Phase 1: pods, catalog, workspaces, users, rules."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BeforeValidator, Field, SecretStr, StringConstraints, model_validator

from charlie.models import PodEnv, PodStatus, Role, RuleScope, RuleSeverity, RuleStatus
from charlie.schemas import ApiModel
from charlie.services import binds, reasons, rule_bundle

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
    workspace_count: int = 0
    # The HDL Library modules this environment runs. Empty means nobody has
    # said which, not that it runs none.
    module_ids: list[int] = Field(default_factory=list)
    module_names: list[str] = Field(default_factory=list)
    # The Report Library reports this pod loads reference data from. Chosen
    # per pod: the library is shared, and no pod wants all of it.
    report_ids: list[int] = Field(default_factory=list)
    transformation_file: FileSummary | None = None
    # Whether the caller may load lookups and mandatory fields from it.
    can_load: bool = False


class PodIn(ApiModel):
    name: PodCode
    customer: Name
    env: PodEnv = PodEnv.uat
    base_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ""
    service_account: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    module_ids: list[int] = Field(default_factory=list)
    report_ids: list[int] = Field(default_factory=list)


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
    # The whole set, or left out to leave it alone: a pod's modules are
    # chosen together, and sending half of them would read as the rest
    # having been turned off. Its reports are chosen the same way.
    module_ids: list[int] | None = None
    report_ids: list[int] | None = None


# -------------------------------------------------------------------- catalog
class TemplateSummary(ApiModel):
    file_name: str
    attribute_count: int
    uploaded_at: datetime


class CollectionTemplateOut(ApiModel):
    """The data collection workbook a business object is collected in.

    No count of anything inside it: the file is never parsed (it is handed
    back as it arrived), so the size is all the console can honestly say
    about it.
    """

    file_name: str
    size: int
    uploaded_by: str
    uploaded_at: datetime


class CollectionObjectOut(ApiModel):
    """One business object on the Data collection templates page.

    The catalog's own business object (a0050): there is one list of them,
    and the workbook is a column on it. What this shape leaves out is
    everything the HDL Library draws - components, their nesting, their
    golden templates - because the two pages are standalone and neither
    shows the other's side of the row.
    """

    id: int
    module_id: int
    name: str
    position: int = 0
    template: CollectionTemplateOut | None = None
    # How many components the HDL Library holds for it. Not drawn as a count
    # - this page says nothing about HDL - but it is what makes an object
    # undeletable here, and the page needs to know before offering a button
    # the server is going to refuse.
    component_count: int = 0


class CollectionModuleOut(ApiModel):
    """A catalog module, carrying only what the collection page reads."""

    id: int
    name: str
    position: int = 0
    business_objects: list[CollectionObjectOut]


class CollectionNameIn(ApiModel):
    """A module's or a business object's name, on the way in.

    The same body adds one and renames it: a name is all either of them is.
    """

    name: str = Field(min_length=1, max_length=120)


class CollectionObjectIn(CollectionNameIn):
    """A business object, which may also be moved to another module."""

    module_id: int | None = None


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
    # Invited through Clerk and not yet arrived. False once they sign in, and
    # false for anybody who was never invited (the seeded and SSO accounts).
    invited: bool = False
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
# -------------------------------------------------------------- bind variables
# What a rule compares against, named in its SQL instead of written into it
# (`charlie.services.binds`). One customer's word for a hire is not the
# next one's, and the value is a parameter of the check rather than part of
# it: the rule's logic is approved once and the words it looks for stay
# configurable.
BindKind = Literal["text", "number", "list"]


class RuleBind(ApiModel):
    """One bind variable: what it is called, what it is for, and its value.

    The value is the one configured when the variable was created, which is
    what a rule runs with unless something nearer says otherwise - a
    workspace's attachment, or a single test.
    """

    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)]
    description: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=binds.MAX_DESCRIPTION)
    ] = ""
    kind: BindKind = "text"
    # Text as typed, a number as a figure, a list as comma-separated items.
    value: Annotated[str, StringConstraints(max_length=binds.MAX_VALUE)] = ""


# The bind variables a request declares. `None` is "unsaid" and leaves what
# the rule already holds; `[]` is "it has none".
Binds = Annotated[list[RuleBind], Field(max_length=binds.MAX_BINDS)]

# Values for one validation, by bind name: what this workspace's attachment
# uses, or what one test is run with. A name the rule does not have is
# refused rather than ignored (`charlie.services.binds.with_values`).
BindValues = Annotated[
    dict[str, Annotated[str, StringConstraints(max_length=binds.MAX_VALUE)]],
    Field(max_length=binds.MAX_BINDS),
]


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
    binds: list[RuleBind] = Field(default_factory=list)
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
    # The values its SQL names, each with its description and the value it is
    # created with. Checked against the SQL, like the reason beside it.
    binds: Binds = Field(default_factory=list)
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
    # The whole set, as the editor holds it: a bind taken out of this list is
    # taken off the rule. Unsent, the rule keeps the binds it has.
    binds: Binds | None = None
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
    # What to use for its bind variables, just for this test. Unsaid, each
    # one's configured value: trying a rule with another customer's codes is
    # a question about the rule, not a change to it.
    binds: BindValues = Field(default_factory=dict)


class SqlTrialIn(RuleTestIn):
    """The same, for SQL that is not a rule yet: the create dialog tries what
    has been typed before anybody saves it."""

    sql: str
    scope: RuleScope = RuleScope.component
    business_object_id: int | None = None
    module_id: int | None = None
    # The bind variables as the editor holds them, declarations and all:
    # there is no rule yet to read them off, so the trial is sent both the
    # names and the values it should fill in.
    declared: Binds = Field(default_factory=list)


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


# --------------------------------------------------------- rules as a file
# A library of checks is work, and work that only exists inside one console
# is work that cannot be reviewed in a pull request, kept in Git, or carried
# to the next project. These are the shapes that travel
# (`charlie.services.rule_bundle`): a rule's own text, and the catalog names
# that say what it is written for - never an id, because the component that
# is 42 here is something else at the other end.


class RulePortable(ApiModel):
    """One rule as a file carries it.

    The query, what its findings mean, and the values it compares against,
    said exactly as the editor holds them. Where it is written for is said in
    names: the module for a module rule, the module and the business object
    for a business object's, all three for one component's, and nothing at
    all for a rule written for any component.

    `author` and `status` are what the rule was where it came from. They are
    written so a file can be read by a person, and nothing is read back from
    them: an imported rule is a draft authored by whoever imported it.
    """

    name: Name
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    scope: WRITTEN_SCOPE = RuleScope.component
    module: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    business_object: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    component: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    sql: Annotated[str, StringConstraints(max_length=20_000)] = ""
    binds: Binds = Field(default_factory=list)
    severity: RuleSeverity = RuleSeverity.error
    include_in_dat: bool | None = None
    reason: Reason = ""
    generated_by: Literal["manual", "claude"] = "manual"
    # Where it came from, for whoever reads the file. Not read back in.
    author: Annotated[str, StringConstraints(max_length=120)] = ""
    status: Annotated[str, StringConstraints(max_length=40)] = ""


class RuleBundle(ApiModel):
    """A file of rules: what format it is in, who took it and when, and them.

    The marker is checked before any of this is read
    (`services.rule_bundle.decode`), so what reaches here is a bundle this
    console knows how to read.
    """

    format: str = rule_bundle.FORMAT
    exported_at: datetime | None = None
    exported_by: str = ""
    rules: Annotated[list[RulePortable], Field(max_length=rule_bundle.MAX_RULES)] = Field(
        default_factory=list
    )


class RuleExportIn(ApiModel):
    """Which rules to take. Named rather than "all of them": the library runs
    to hundreds, and what somebody wants out of it is a handful."""

    rule_ids: Annotated[list[int], Field(min_length=1, max_length=rule_bundle.MAX_RULES)]


# What importing one rule would do, and - where it would not be imported -
# why not. A preview exists so that nothing about an import is a surprise:
# the dialog shows this list, and the import that follows does what it said.
#
#   new        it is not here; it will be created as a draft
#   renamed    the name is taken by a different rule, so the copy is marked
#   duplicate  this rule is already in the library; nothing to do
#   unknown    it is written for something this catalog does not have
#   invalid    its SQL, reason or variables are refused here
ImportVerdict = Literal["new", "renamed", "duplicate", "unknown", "invalid"]


class RuleImportItem(ApiModel):
    """One rule in the file, and what importing it would do."""

    # Its place in the file, so a dialog can tick rules by something stable
    # even where two of them share a name.
    index: int
    rule: RulePortable
    verdict: ImportVerdict
    # The name it would be created under: its own, or a free one.
    name: str
    # A sentence for the dialog - why it was renamed, what is missing, what
    # the SQL check said. Empty for a rule with nothing to answer for.
    note: str = ""
    # What it is written for, as this catalog names it. Empty when that is
    # the thing this catalog does not have.
    reach: str = ""


class RuleImportPlanOut(ApiModel):
    """What one file holds, read against this catalog and this library."""

    file_name: str = ""
    exported_at: datetime | None = None
    exported_by: str = ""
    rules: list[RuleImportItem] = Field(default_factory=list)


class RuleImportIn(ApiModel):
    """The rules to create, as the preview handed them back.

    The file itself is not sent again: it was read once, and what the person
    ticked in the dialog is a list of rules. Every one of them is checked
    again here all the same - the catalog and the library can both have moved
    since the preview, and the preview is advice rather than permission.
    """

    rules: Annotated[list[RulePortable], Field(min_length=1, max_length=rule_bundle.MAX_RULES)]


class RuleSkipped(ApiModel):
    """A rule the import did not create, and why. The preview will usually
    have said so already; this is what happened, which is not the same
    thing - a name can be taken, or a component deleted, in between."""

    name: str
    reason: str


class RuleImportOut(ApiModel):
    created: list[RuleOut] = Field(default_factory=list)
    skipped: list[RuleSkipped] = Field(default_factory=list)


# ------------------------------------------------ a tickful of rules at once
# Approving and deleting are one rule at a time everywhere else, because each
# is a decision about that rule. Ticks in the library are the other case: a
# reviewer saying yes to the eleven rules an import brought in, an author
# clearing out the drafts of a project that ended. What these share with the
# import is the answer - what was done, beside what was not and why, because
# refusing eleven good rules over the twelfth is not a kindness.


class RuleBulkIn(ApiModel):
    ids: Annotated[list[int], Field(min_length=1, max_length=rule_bundle.MAX_RULES)]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""


class RuleBulkOut(ApiModel):
    """What the action did, in the words the console repeats back.

    `done` carries names rather than rules: the library is refetched after
    any of this, and a name is what a sentence about it needs.
    """

    done: list[str] = Field(default_factory=list)
    skipped: list[RuleSkipped] = Field(default_factory=list)


# ------------------------------------------------------------------- overview
class OverviewOut(ApiModel):
    workspaces: int
    pods: int
    pods_without_credentials: int
    rules: int
    rules_unused: int
    rules_awaiting_approval: int
    runs: int
