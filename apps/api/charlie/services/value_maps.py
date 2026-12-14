"""What a legacy value becomes: the template, the file, and the lookup.

Step 4 reshapes a sheet and formats each value for its type, but it cannot
change a value. A customer writing `HIRE_OLD` where Oracle wants `HIRE`, or
`15/01/2024` where a DATE attribute needs a date it can read, gets a .dat
that fails on the pod. This is the mapping between the two.

The template names the business object, the component and each attribute,
and leaves the values to the analyst. Those names are what an uploaded file
is matched by, so filling them in is what stops a sheet mapping nothing; the
values themselves are knowledge of the customer's data rather than something
to be read off it.

Mappings are kept on the pod, which is what `PodTransformationFile` always
claimed, so one sheet serves every workspace on it. Every row carries its
business object, component and attribute, so an upload replaces the mappings
of the components it names and leaves the rest standing.
"""

import io
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any

from openpyxl import Workbook
from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from charlie.models import PodTransformation
from charlie.models.base import utcnow
from charlie.services import workbook
from charlie.services.workbook import SheetData

SHEET = "Transformations"
HEADERS = ("BO Name", "Component", "Attribute", "Legacy Value", "Transformed Value")
VALUE_LIMIT = 240
# The three name columns are varchar(120) on `PodTransformation`, and a cell
# longer than that is no name the catalog could hold. They are cut to their own
# column rather than to VALUE_LIMIT: PostgreSQL refuses an over-long value
# outright, so one long cell in the Attribute column answered the upload with a
# 500. SQLite, which the local tests use, stores it and says nothing.
NAME_LIMIT = 120


def _key(name: str) -> str:
    """Headers match the way a report's do: case, spaces and underscores are
    not what tells two columns apart."""
    return re.sub(r"[\s_]+", "", name).lower()


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _cut(value: Any, limit: int = VALUE_LIMIT) -> str:
    return _text(value)[:limit]


# ------------------------------------------------------------- the mappings
def lookup(db: Session, pod_id: int | None, component_name: str) -> dict[tuple[str, str], str]:
    """One component's mappings, keyed as `transform.transform` reads them:
    the attribute's name and the customer's text."""
    if pod_id is None:
        return {}
    rows = db.execute(
        select(
            PodTransformation.attribute_name,
            PodTransformation.legacy_value,
            PodTransformation.transformed_value,
        ).where(
            PodTransformation.pod_id == pod_id,
            PodTransformation.component_name == component_name,
        )
    )
    return {(attribute, legacy): mapped for attribute, legacy, mapped in rows}


def mapped_values(db: Session, pod_id: int | None, component_name: str) -> int:
    """How many mappings this component has, for the step to report."""
    return len(lookup(db, pod_id, component_name))


# -------------------------------------------------------------- the template
def template(bo_name: str, component_name: str, attributes: Sequence[str]) -> bytes:
    """The sheet an analyst fills in: one row per attribute, named.

    The names are filled in because they are what the file is matched by -
    getting one wrong silently maps nothing. The values are not: which legacy
    values matter is the analyst's knowledge of the customer's data, not
    something read off a sample of it, and a row is added per value they mean
    to map.

    It needs nothing but the catalog, so it can be downloaded before the
    Customer Data workbook is.
    """
    book = Workbook(write_only=True)
    out = book.create_sheet(title=SHEET)
    out.append(workbook.row(out, HEADERS))
    for name in attributes:
        out.append(workbook.row(out, [bo_name, component_name, name, "", ""]))
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


# ---------------------------------------------------------------- the upload
@dataclass
class Parsed:
    """A filled sheet, as read."""

    # {(bo, component): {(attribute, legacy): transformed}}
    rows: dict[tuple[str, str], dict[tuple[str, str], str]] = field(default_factory=dict)
    skipped: int = 0  # nothing to map to
    duplicates: int = 0  # the same legacy value twice; the last wins

    @property
    def components(self) -> list[str]:
        return sorted({component for _, component in self.rows})

    @property
    def stored(self) -> int:
        return sum(len(values) for values in self.rows.values())


class FileError(ValueError):
    """The sheet cannot be read as a transformation file."""


def parse(sheet: SheetData) -> Parsed:
    """The filled template, by the components it covers.

    Every column must be there. A file whose headers do not line up would
    otherwise read as a sheet full of blanks and quietly map nothing.
    """
    where = {_key(header): index for index, header in enumerate(sheet.headers) if header}
    missing = [name for name in HEADERS if _key(name) not in where]
    if missing:
        raise FileError(
            "The file is missing the "
            + ", ".join(missing)
            + (" column" if len(missing) == 1 else " columns")
            + ". Download the template and fill that in."
        )
    at = {name: where[_key(name)] for name in HEADERS}
    parsed = Parsed()
    for row in sheet.rows:

        def cell(name: str, limit: int = VALUE_LIMIT, row: list[Any] = row) -> str:
            index = at[name]
            return _cut(row[index] if index < len(row) else None, limit)

        bo, component = cell("BO Name", NAME_LIMIT), cell("Component", NAME_LIMIT)
        attribute, legacy = cell("Attribute", NAME_LIMIT), cell("Legacy Value")
        mapped = cell("Transformed Value")
        if not (bo and component and attribute and legacy):
            continue  # a note row, or a blank one
        if not mapped:
            parsed.skipped += 1  # nothing to say about this value
            continue
        values = parsed.rows.setdefault((bo, component), {})
        if (attribute, legacy) in values:
            parsed.duplicates += 1
        values[(attribute, legacy)] = mapped
    return parsed


def store(db: Session, pod_id: int, parsed: Parsed, by: str) -> None:
    """Replace the mappings of every component the file names, and no others.

    A file is self-describing about what it covers, so each component's step
    4 stands alone without one master spreadsheet for the whole pod.
    """
    moment = utcnow()
    payload: list[dict[str, Any]] = []
    for (bo, component), values in parsed.rows.items():
        db.execute(
            delete(PodTransformation).where(
                PodTransformation.pod_id == pod_id,
                PodTransformation.bo_name == bo,
                PodTransformation.component_name == component,
            )
        )
        payload.extend(
            {
                "pod_id": pod_id,
                "bo_name": bo,
                "component_name": component,
                "attribute_name": attribute,
                "legacy_value": legacy,
                "transformed_value": mapped,
                "uploaded_by": by,
                "uploaded_at": moment,
            }
            for (attribute, legacy), mapped in values.items()
        )
    if payload:
        db.execute(insert(PodTransformation), payload)


def covered(db: Session, pod_id: int | None) -> Iterable[str]:
    """The components this pod has mappings for, for the Pods page."""
    if pod_id is None:
        return []
    return sorted(
        set(
            db.scalars(
                select(PodTransformation.component_name).where(PodTransformation.pod_id == pod_id)
            )
        )
    )
