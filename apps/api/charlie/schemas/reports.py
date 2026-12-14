"""The Report Library and pods' reference data (Phase 4.4)."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field, StringConstraints, field_validator

from charlie.models import ItemStatus, LoadKind, LoadStatus, ReportCategory
from charlie.schemas import ApiModel
from charlie.services.reports import catalog_path
from charlie.services.rule_schema import ATTRIBUTE_LOOKUPS, PORTABLE, WILDCARD_NAME

# Made absolute before it is measured, so a pasted path missing its leading
# slash is the path it plainly is.
Path = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=500)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
# The table a report fills: a plain SQL identifier, because rules read it by name.
TableName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=2, max_length=60, pattern=r"^[a-z][a-z0-9_]*$"
    ),
]


def _path(value: Any) -> Any:
    return catalog_path(value) if isinstance(value, str) else value


def _own_table(value: str | None) -> str | None:
    """A report cannot take one of the names a rule already reads the rows
    being validated by: `staging` is those rows under the portable name, and
    `component` is the wildcard's own word (`charlie.services.rule_schema`).

    A component's own table is named after the component - `PersonName` - and
    cannot collide with a report's, which is lower case and `rpt_`-prefixed.
    """
    if value is not None and value.lower() in {PORTABLE, WILDCARD_NAME}:
        raise ValueError(f"{value} is the name a rule reads the loaded rows by")
    # Nor the table a run assembles from every lookup report at once. A report
    # pointed at it would be staged over the top of that, and the one table
    # whose shape does not depend on what a customer called their reports
    # would start depending on it.
    if value is not None and value.lower() == ATTRIBUTE_LOOKUPS.name:
        raise ValueError(f"{value} is the table a run builds from every lookup report")
    return value


class ReportIn(ApiModel):
    name: Name
    catalog_path: Path
    category: ReportCategory
    # The HDL Library module this belongs to. None means it says which.
    module_id: int | None = None
    attribute_format: Literal["xlsx", "csv"] = "xlsx"
    # Left out: named after the report ("Lookup values" -> rpt_lookup_values).
    table_name: TableName | None = None
    params: dict[str, str] = Field(default_factory=dict)

    _absolute = field_validator("catalog_path", mode="before")(_path)
    _table = field_validator("table_name")(_own_table)


class ReportPatch(ApiModel):
    name: Name | None = None
    catalog_path: Path | None = None
    category: ReportCategory | None = None
    # Both "leave it alone" and "take the module off" have to be sayable, and
    # None is already the first: `unset` is the second, and the router tells
    # them apart by whether the field was in the body at all.
    module_id: int | None = None
    attribute_format: Literal["xlsx", "csv"] | None = None
    table_name: TableName | None = None
    params: dict[str, str] | None = None

    _absolute = field_validator("catalog_path", mode="before")(_path)
    _table = field_validator("table_name")(_own_table)


class ReportColumn(ApiModel):
    name: str
    type: str
    source: str = ""  # the header the report returned it under


class ReportOut(ApiModel):
    id: int
    name: str
    catalog_path: str
    category: ReportCategory
    module_id: int | None
    # Sent with the id so the library can show and group by module without
    # fetching the catalog to do it.
    module_name: str
    attribute_format: Literal["xlsx", "csv"]
    table_name: str
    columns: list[ReportColumn]
    columns_at: datetime | None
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
    table: str
    columns: list[ReportColumn]
    rows: list[list[str]]
    total: int


class ReferenceOut(ApiModel):
    table: str
    report_id: int | None
    report_name: str
    rows: int
    loaded_by: str
    loaded_at: datetime
    # The batch these rows came from, and the moment it was started. Tables
    # sharing a batchAt were loaded together and are in step with each other;
    # null for rows loaded one report at a time by an older build.
    batch_at: datetime | None = None
    load_id: int | None = None


# -------------------------------------------- running reports in the worker
class LoadIn(ApiModel):
    """What to run. Named reports win; otherwise every report in these
    categories, which is how lookups and mandatory fields are asked for
    together and end up in step."""

    report_ids: list[int] | None = None
    categories: list[ReportCategory] | None = None


class LoadItemOut(ApiModel):
    id: int
    report_id: int
    report_name: str
    category: str
    table_name: str
    status: ItemStatus
    rows: int
    error: str
    started_at: datetime | None
    finished_at: datetime | None


class LoadOut(ApiModel):
    id: int
    pod_id: int
    kind: LoadKind
    status: LoadStatus
    error: str
    started_by: str
    started_at: datetime
    finished_at: datetime | None
    # What the progress bar is drawn from: reports finished out of reports
    # asked for. BI Publisher reports no progress while a report runs, so
    # there is no honest percentage within one - only this count, and the
    # elapsed time the browser works out from startedAt.
    done: int
    total: int
    rows: int
    finished: bool
    items: list[LoadItemOut]
    # A try keeps no rows; its first ones are here once it has succeeded.
    preview: TryOut | None = None


class CatalogItemOut(ApiModel):
    name: str
    path: str
    kind: str  # folder | report
