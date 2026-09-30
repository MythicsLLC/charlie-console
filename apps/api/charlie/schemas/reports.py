"""The Report Library and pods' reference data (Phase 4.4)."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field, StringConstraints, field_validator

from charlie.models import ReportCategory
from charlie.schemas import ApiModel
from charlie.services.reports import TARGETS

Path = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=2, max_length=500, pattern=r"^/")
]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


def _known_table(value: str | None) -> str | None:
    if value is not None and value not in TARGETS:
        raise ValueError(f"{value} is not a reference table")
    return value


class ReportIn(ApiModel):
    name: Name
    catalog_path: Path
    category: ReportCategory
    attribute_format: Literal["xlsx", "csv"] = "xlsx"
    target_table: str | None = None
    params: dict[str, str] = Field(default_factory=dict)

    _table = field_validator("target_table")(_known_table)


class ReportPatch(ApiModel):
    name: Name | None = None
    catalog_path: Path | None = None
    category: ReportCategory | None = None
    attribute_format: Literal["xlsx", "csv"] | None = None
    target_table: str | None = None
    params: dict[str, str] | None = None

    _table = field_validator("target_table")(_known_table)


class ReportOut(ApiModel):
    id: int
    name: str
    catalog_path: str
    category: ReportCategory
    attribute_format: Literal["xlsx", "csv"]
    target_table: str | None
    params: dict[str, Any]
    created_by: str
    created_at: datetime


class TargetColumn(ApiModel):
    name: str
    type: str


class TargetOut(ApiModel):
    name: str
    description: str
    columns: list[TargetColumn]


class TryIn(ApiModel):
    pod_id: int


class TryOut(ApiModel):
    columns: list[str]
    rows: list[list[str]]
    total: int


class ReferenceOut(ApiModel):
    table: str
    report_id: int | None
    report_name: str
    rows: int
    loaded_by: str
    loaded_at: datetime


class CatalogItemOut(ApiModel):
    name: str
    path: str
    kind: str  # folder | report
