"""Request and response models for Phase 2: the journey, workbooks, templates."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import ConfigDict, Field, StringConstraints

from charlie.schemas import ApiModel
from charlie.services import actions


class SheetOut(ApiModel):
    name: str
    rows: int
    columns: list[str]


class WorkbookOut(ApiModel):
    business_object_id: int
    file_name: str
    size: int
    sheets: list[SheetOut]
    uploaded_by: str
    uploaded_at: datetime
    # Where the rows of this workbook stand: "" for one uploaded before
    # a0017, whose rows were never landed.
    status: str = ""


class SheetPreview(ApiModel):
    """What a chosen file holds for one component, before anything is kept."""

    component_id: int
    # The sheet this component's rows would come from, or null where the
    # file has no sheet by its name.
    sheet: SheetOut | None = None
    # How many of that sheet's columns the template does not carry, which is
    # what the component's flexfield mapping would be about.
    flexfields: int = 0


class WorkbookPreviewOut(ApiModel):
    """A file that has been read but not uploaded: what it would land, per
    component, and what it is called.

    Read with the same reader the upload uses, so what the dialog shows is
    what the upload would do - and nothing is stored, landed or wiped by
    asking.
    """

    file_name: str
    size: int
    components: list[SheetPreview] = Field(default_factory=list)
    # Sheets in the file that no component of this business object is named
    # after. Not an error - a workbook routinely carries a cover sheet and
    # instructions - but worth saying, because a misspelt tab name reads the
    # same way as a missing one.
    unmatched: list[str] = Field(default_factory=list)


class SourceKey(ApiModel):
    key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


# One of the customer's own action codes, as somebody typed it into the
# dialog. Compared without case and without caring how much space is between
# its words (`charlie.services.actions.key`), so it is stored as written.
# A blank one is dropped rather than refused: a dialog of free-text boxes
# is read as the codes it holds, and a trailing comma in one of them is
# not a request worth turning down (`charlie.services.actions.codes`).
ActionCode = Annotated[str, StringConstraints(strip_whitespace=True, max_length=actions.MAX_CODE)]
Codes = Annotated[list[ActionCode], Field(default_factory=list, max_length=actions.MAX_CODES)]
# An attribute or column of this component, as it is spelt there. Empty is
# "the usual names".
ColumnName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=actions.MAX_COLUMN)]


class ActionCodes(ApiModel):
    """What this customer calls the events a worker's history moves on at.
    The workspace's, not one component's: one extract is written by one
    legacy system, so a rehire is the same word on every tab of it.

    Rehire, Global transfer and Change legal employer each open the next work
    relationship, and those three are the ones the dialog asks for, because
    they are the three that move the count on. A hire opens a person's first,
    which their first row is counted as whatever its action says, and an
    assignment change happens inside the one it is already in - which is also
    what every action nobody named does. That count is what `{Iterator}`
    counts in a source key where any of these is named
    (`charlie.services.actions`). Named for nothing - which every workspace
    means until the dialog is filled in - `{Iterator}` stays the row's
    position in the sheet.

    All five are carried, validated and read back: two of them are no longer
    asked for, and a workspace that answered them while they were keeps its
    words rather than having them dropped by a dialog that stopped showing
    the box.
    """

    hire: Codes
    rehire: Codes
    global_transfer: Codes
    change_legal_employer: Codes
    assignment_change: Codes


class ActionColumns(ApiModel):
    """Which column one component holds the action in.

    Empty is the usual names - ActionCode and its like, in the order
    `charlie.services.actions` gives them. Named, that name is looked for
    and nothing else is, because a guess is what choosing replaces: one
    customer's tab writes ActionCode and the next writes ACTION_TYPE.

    What the count starts again for is not here and is never asked: it is
    the person number, on every component, because a work relationship
    belongs to a person.
    """

    action: ColumnName = ""


class IncludedIn(ApiModel):
    """The components of one business object that take part in its output."""

    component_ids: list[int] = Field(default_factory=list)


class ComponentState(ApiModel):
    component_id: int
    # Whether it goes into the business object's .dat and error report.
    included: bool = True
    sheet: SheetOut | None
    # How many descriptive flexfields this workspace loads for it. The
    # Customer Data dialog offers a mapping per component and has to know,
    # before anybody opens one, which components have anything to map.
    flexfields: int = 0
    attributes_reviewed_by: str
    attributes_reviewed_at: datetime | None
    source_keys: list[SourceKey]
    # Which column this component holds the action in. Empty is every
    # component until somebody chooses: the usual names are looked for.
    action_columns: ActionColumns = Field(default_factory=ActionColumns)
    transformed_at: datetime | None
    transformed_by: str
    transformed_rows: int
    transform_notes: list[str]
    landed_rows: int = 0
    landed_at: datetime | None = None
    land_notes: list[str] = Field(default_factory=list)
    oracle_fetched_at: datetime | None
    validated_at: datetime | None
    dat_reviewed_by: str
    dat_reviewed_at: datetime | None
    active_rules: int


class JourneyOut(ApiModel):
    workspace_id: int
    # The workspace's words for the five events: every component of it counts
    # by these (`charlie.services.actions`).
    action_codes: ActionCodes = Field(default_factory=ActionCodes)
    workbooks: list[WorkbookOut]
    components: list[ComponentState]


class ProgressPatch(ApiModel):
    attributes_reviewed: bool | None = None
    dat_reviewed: bool | None = None
    source_keys: list[SourceKey] | None = Field(default=None, max_length=100)
    # Which column this component holds the action in. `None` is "unsaid"
    # and leaves what it already holds; empty is "the usual names".
    action_columns: ActionColumns | None = None


class AttributeOut(ApiModel):
    id: int
    name: str
    # The catalog's type and load decisions, with the workspace's overrides on
    # top. These are what a validation run stages, so a report never changes
    # them; what the pod says is reported beside them, below.
    data_type: str
    required: bool
    key: bool
    included: bool
    # The pod's lookup where it has one, else the catalog's. `lookups` holds
    # every lookup the pod binds to the attribute — a few attributes have two
    # — ordered, with `lookup` the first of them.
    lookup: str
    lookups: list[str] = Field(default_factory=list)
    # "component" when the pod's lookup named this component, "setup" when it
    # is one of the pod-wide ones matched on the attribute's name alone,
    # "catalog" when the pod has none and the catalog's value is showing.
    lookup_source: str = "catalog"
    # Generated from the pod's data type where it has one, so the cell never
    # describes a transformation the loader does not perform.
    transformation: str
    # What the instance itself says, shown beside the catalog's view so a
    # disagreement is visible rather than silently resolved either way.
    instance_data_type: str = ""
    instance_data_types: list[str] = Field(default_factory=list)
    data_type_ambiguous: bool = False
    instance_required: bool | None = None
    user_key_names: list[str] = Field(default_factory=list)
    helper_text: str = ""
    # The batch that loaded the pod's facts; null when it has loaded none.
    instance_loaded_at: datetime | None = None
    overridden: bool = False
    # The column of this workspace's staging table that holds it, once the
    # first transform has given it one. Empty before that: the table is made
    # when there is data to put in it.
    column: str = ""
    # A descriptive flexfield - from the pod, the customer's workbook or the
    # golden template - rather than something the catalog carries. It sits in
    # a reserved slot, which is why the column is worth showing: nothing about
    # its name says where it went.
    flexfield: bool = False
    # The column of the customer's workbook that fills it, where that is not
    # its own name, and what its values mean. Both are a flexfield's: the
    # instance names the segment, the customer names the column, and nothing
    # but a mapping joins the two.
    source_column: str = ""
    declared_type: str = ""
    # The library's template no longer lists it. Not loaded, and not dropped:
    # its column still holds whatever was staged in it before the sync.
    removed: bool = False


class AttributePatch(ApiModel):
    field: Literal["required", "key", "included"]
    value: bool


class FlexfieldIn(ApiModel):
    """What this workspace does with one column the template does not carry:
    which slot carries it, and what its values mean."""

    column: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
    # flex1 .. flex15, or empty to stop loading it.
    slot: Annotated[str, StringConstraints(strip_whitespace=True, max_length=20)] = ""
    # What the values in this column mean, which is what the transform reads
    # them as and what the staging table ends up holding. Every one of these
    # fits the slot it is carried in - the slots are varchar(240) for every
    # workspace, because a rule written against `flex3` has to find the same
    # shape wherever it runs - so the type says how to read the text, not how
    # wide the column is. BLOB and CLOB are not offered: nothing in a
    # spreadsheet cell becomes either, and neither would fit.
    declared_type: Literal["", "VARCHAR", "NUMBER", "DATE", "TIMESTAMP", "TIME", "FLAG"] = ""


class FlexfieldsIn(ApiModel):
    """Saved whole: a slot carries one column, and which column is in which
    slot can only be read as a set."""

    columns: list[FlexfieldIn] = Field(default_factory=list)


class FlexfieldOut(ApiModel):
    """One column of the customer's sheet that the golden template does not
    carry, and where this workspace puts it."""

    column: str
    slot: str = ""
    declared_type: str = ""


class FlexfieldsOut(ApiModel):
    """A component's flexfields: the extra columns, and the slots there are
    to carry them in."""

    # The sheet these came from, empty when no workbook is uploaded yet.
    sheet: str = ""
    columns: list[FlexfieldOut] = Field(default_factory=list)
    # Every slot, and the column it carries now - so the dialog can offer the
    # free ones and say what the taken ones are busy with.
    slots: dict[str, str] = Field(default_factory=dict)


class AttributeDriftOut(ApiModel):
    """What this workspace's copy of the attributes and the library's
    template disagree about. All three empty: they say the same thing."""

    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    retyped: list[str] = Field(default_factory=list)


class AttributeSyncOut(AttributeDriftOut):
    """What a sync did, and the attributes as they stand after it.

    `stale_rows` is how many staged rows stopped counting as a transform:
    they are still there, and the component has to be transformed again
    before it can be validated under the shape it now has.
    """

    stale_rows: int = 0
    attributes: list[AttributeOut] = Field(default_factory=list)


class TransformationFileOut(ApiModel):
    """What an uploaded transformation file did.

    `stored` counts the mappings kept; `skipped` the rows left with nothing to
    map to, which load unchanged; `duplicates` the rows that named a value an
    earlier row had already named, where the last one won.
    """

    file_name: str
    components: list[str]
    stored: int
    skipped: int
    duplicates: int
    # How many this component has now, which is what step 4 shows.
    mappings: int


class LookupValue(ApiModel):
    code_name: str
    value: str
    meaning: str
    enabled_flag: str
    effective_date: str


class LookupValuesOut(ApiModel):
    """A page of one attribute's permitted values, as the pod returned them.

    `total` is every value matching, not the page: one lookup in a real
    instance holds 40 629, so the popup pages and searches rather than
    listing them. `loaded_at` is null when the pod has loaded no report,
    which is a different thing from a lookup with no values and reads
    differently in the popup.
    """

    values: list[LookupValue]
    total: int
    page: int
    page_size: int
    lookups: list[str]
    pod_name: str
    loaded_at: datetime | None = None


class TransformOut(ApiModel):
    rows: int
    headers: list[str]
    preview: list[list[str]]
    notes: list[str]


class DatPreview(ApiModel):
    lines: list[str]
    total_records: int
    # Records the validation keeps out of the file, so the preview and the
    # file agree on how many records load.
    excluded: int = 0
    file_name: str


class AttachedRule(ApiModel):
    rule_id: int
    active: bool
    added_by: str


class AttachRules(ApiModel):
    rule_ids: list[int] = Field(min_length=1, max_length=200)


class RuleToggle(ApiModel):
    """A change to one attached rule: whether it runs here.

    Whether, and nothing else. A bind variable's value belongs to the rule in
    the library and nowhere else, so an attachment says that this component
    is checked and never what the check is about (`charlie.services.binds`).

    Nothing else is accepted, rather than quietly ignored: a console still
    offering a workspace its own values is told so, instead of reporting a
    value saved that no validation would ever read.
    """

    model_config = ConfigDict(extra="forbid")

    active: bool | None = None


class TemplateOut(ApiModel):
    component_id: int
    file_name: str
    attribute_count: int
    record_count: int
    uploaded_by: str
    uploaded_at: datetime
    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)


class FileOut(ApiModel):
    file_name: str
    size: int
    uploaded_by: str
    uploaded_at: datetime


JsonDict = dict[str, Any]


# ------------------------------------------------- the business-object .dat
class DatComponent(ApiModel):
    id: int
    name: str
    rows: int
    # Records a rule rejected, which this file does not carry. Older files
    # were built before any rule could say that, so they do not record it.
    excluded: int = 0


class DatSkipped(ApiModel):
    id: int
    name: str
    reason: str


class DatFileOut(ApiModel):
    id: int
    file_name: str
    size: int
    sha256: str
    records: int
    components: list[DatComponent]
    skipped: list[DatSkipped]
    created_by: str
    created_at: datetime
    # Something it was built from changed since: a component was transformed
    # or validated again, or lost its validation.
    out_of_date: bool = False
    stale_components: list[str] = Field(default_factory=list)
