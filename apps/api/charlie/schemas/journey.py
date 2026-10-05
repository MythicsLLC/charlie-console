"""Request and response models for Phase 2: the journey, workbooks, templates."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field, StringConstraints

from charlie.schemas import ApiModel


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


class SourceKey(ApiModel):
    key: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class ComponentState(ApiModel):
    component_id: int
    sheet: SheetOut | None
    attributes_reviewed_by: str
    attributes_reviewed_at: datetime | None
    source_keys: list[SourceKey]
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
    workbooks: list[WorkbookOut]
    components: list[ComponentState]


class ProgressPatch(ApiModel):
    attributes_reviewed: bool | None = None
    dat_reviewed: bool | None = None
    source_keys: list[SourceKey] | None = Field(default=None, max_length=100)


class AttributeOut(ApiModel):
    id: int
    name: str
    data_type: str
    required: bool
    key: bool
    included: bool
    lookup: str
    transformation: str
    overridden: bool = False


class AttributePatch(ApiModel):
    field: Literal["required", "key", "included"]
    value: bool


class TransformOut(ApiModel):
    rows: int
    headers: list[str]
    preview: list[list[str]]
    notes: list[str]


class DatPreview(ApiModel):
    lines: list[str]
    total_records: int
    file_name: str


class AttachedRule(ApiModel):
    rule_id: int
    active: bool
    added_by: str


class AttachRules(ApiModel):
    rule_ids: list[int] = Field(min_length=1, max_length=200)


class RuleToggle(ApiModel):
    active: bool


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
