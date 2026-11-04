"""What the pod says about an attribute, projected out of two reports.

Two reports a customer already runs carry the lookup an attribute uses, the
values behind it, and the attribute's data type. Their rows land in
`pod_reference_data` like any report's and the rules read them there. The same
load is projected here into `pod_attribute_lookups` and
`pod_attribute_metadata`, because that JSON column holds ~122 000 rows per pod
and one lookup can hold 40 000 values: the workspace's popup searches and
pages in SQL instead of deserializing all of it per request.

A report is recognized by the columns its last run returned, never by its
name: a customer may call these reports anything, rename them, or hold
several. Nothing here knows a report's name.

The lookup report holds two populations, and they attach to an attribute
differently. `Manage Common Lookup` and `Manage Independent ValueSets` name
the business object and component; the other fifteen `LOV_Type`s name neither
and belong to an attribute by name alone, pod-wide — every component with a
`Country` attribute takes the instance's country list. Which kind a row is is
read off the row itself (is `BO_NAME` blank?) rather than from a list of
`LOV_Type`s kept here, so a customer's sixteenth setup type needs no change.
"""

import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal

from sqlalchemy import delete, func, insert, or_, select
from sqlalchemy.orm import Session

from charlie.models import PodAttributeLookup, PodAttributeMetadata
from charlie.services import transform

Kind = Literal["lookup", "metadata"]

# Headers as the two reports spell them. Matched ignoring case, spaces and
# underscores, the way `reports.shape` matches them, so `HDL_Attribute_Name`,
# `HDL Attribute Name` and `hdlattributename` are one column.
LOOKUP_HEADERS: dict[str, str] = {
    "lov_type": "LOV_Type",
    "bo_name": "BO_NAME",
    "component_name": "COMP_NAME",
    "attribute_name": "HDL_Attribute_Name",
    "code_name": "CODE_Name",
    "value": "Value",
    "meaning": "Meaning",
    "description": "Description",
    "enabled_flag": "Enabled_Flag",
    "effective_date": "Effective_Date",
    "country": "Country",
    "dff_name": "DFF_Name",
}
METADATA_HEADERS: dict[str, str] = {
    "bo_name": "BO HDL File Name",
    "component_name": "Component Name",
    "attribute_name": "HDL Attribute Name",
    "required": "Required",
    "user_key_names": "User Key Names",
    "data_type": "Data Type",
    "helper_text": "Helper_Text",
}

# The columns that must all be present for a report to be one of the two.
# `code_name` and `value` are what only the lookup report has; `required` and
# `data_type` are what only the mandatory-fields report has.
LOOKUP_REQUIRED = ("lov_type", "attribute_name", "code_name", "value")
METADATA_REQUIRED = ("bo_name", "component_name", "attribute_name", "required", "data_type")

# Column widths from a0019. A value longer than its column would fail the
# whole load, and a load that fails teaches an analyst nothing; the text is
# cut instead, as `transform` reports what it could not do rather than
# refusing the file.
WIDTHS: dict[str, int] = {
    "lov_type": 60,
    "bo_name": 120,
    "component_name": 120,
    "attribute_name": 120,
    "code_name": 120,
    "value": 240,
    "meaning": 240,
    "enabled_flag": 1,
    "effective_date": 20,
    "country": 120,
    "dff_name": 60,
    "data_type": 20,
    "helper_text": 240,
}

TRUE = {"y", "yes", "true", "1"}


def _key(name: str) -> str:
    return re.sub(r"[\s_]+", "", name).lower()


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _cut(value: Any, field_name: str) -> str:
    text = _text(value)
    width = WIDTHS.get(field_name)
    return text[:width] if width else text


@dataclass
class Reader:
    """Reads the logical fields out of a report's rows, whatever it called its
    columns. `fields` maps a logical name to the key the rows actually use."""

    fields: dict[str, str]

    def get(self, row: Mapping[str, Any], name: str) -> Any:
        key = self.fields.get(name)
        return None if key is None else row.get(key)

    def has(self, names: Iterable[str]) -> bool:
        return all(name in self.fields for name in names)


def reader_for(columns: Sequence[Mapping[str, Any]], headers: dict[str, str]) -> Reader:
    """A reader over `fitted.stored()`-shaped columns.

    A column is matched on the header the report returned (`source`) or on the
    name it was stored under, so a column renamed on the way in still reads.
    """
    where: dict[str, str] = {}
    for column in columns:
        name = _text(column.get("name"))
        if not name:
            continue
        for spelling in (column.get("source"), name):
            if spelling:
                where.setdefault(_key(str(spelling)), name)
    return Reader(
        {
            logical: where[_key(header)]
            for logical, header in headers.items()
            if _key(header) in where
        }
    )


def recognize(columns: Sequence[Mapping[str, Any]]) -> Kind | None:
    """Which of the two reports this is, by its columns, or None."""
    if reader_for(columns, LOOKUP_HEADERS).has(LOOKUP_REQUIRED):
        return "lookup"
    if reader_for(columns, METADATA_HEADERS).has(METADATA_REQUIRED):
        return "metadata"
    return None


# ------------------------------------------------------------------- lookups
def lookup_rows(
    columns: Sequence[Mapping[str, Any]], rows: Iterable[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """The lookup report's rows as `pod_attribute_lookups` takes them, at the
    report's own grain: one row per permitted value."""
    reader = reader_for(columns, LOOKUP_HEADERS)
    out: list[dict[str, Any]] = []
    for row in rows:
        code_name = _cut(reader.get(row, "code_name"), "code_name")
        attribute_name = _cut(reader.get(row, "attribute_name"), "attribute_name")
        if not code_name or not attribute_name:
            # A row naming no lookup or no attribute can never be resolved.
            continue
        out.append(
            {
                "lov_type": _cut(reader.get(row, "lov_type"), "lov_type"),
                "bo_name": _cut(reader.get(row, "bo_name"), "bo_name"),
                "component_name": _cut(reader.get(row, "component_name"), "component_name"),
                "attribute_name": attribute_name,
                "code_name": code_name,
                "value": _cut(reader.get(row, "value"), "value"),
                "meaning": _cut(reader.get(row, "meaning"), "meaning"),
                "description": _text(reader.get(row, "description")),
                "enabled_flag": _cut(reader.get(row, "enabled_flag"), "enabled_flag").upper(),
                "effective_date": _cut(reader.get(row, "effective_date"), "effective_date"),
                "country": _cut(reader.get(row, "country"), "country"),
                "dff_name": _cut(reader.get(row, "dff_name"), "dff_name"),
            }
        )
    return out


# ------------------------------------------------------------------ metadata
@dataclass
class Facts:
    """One attribute's facts, gathered from the rows the report spent on it."""

    required: bool = False
    types: Counter[str] = field(default_factory=Counter)
    user_keys: list[str] = field(default_factory=list)
    helper_text: str = ""

    def add(self, required: str, data_type: str, user_key: str, helper_text: str) -> None:
        # Required on any Yes: a false mandatory costs an analyst a glance, a
        # missed one costs a failed load.
        if required.lower() in TRUE:
            self.required = True
        if data_type:
            self.types[data_type.upper()] += 1
        if user_key and user_key not in self.user_keys:
            self.user_keys.append(user_key)
        if helper_text and not self.helper_text:
            self.helper_text = helper_text

    def data_type(self) -> str:
        """The most frequent type, ties going to the one seen first."""
        return self.types.most_common(1)[0][0] if self.types else ""

    def data_types(self) -> list[str]:
        """Every distinct type, so a disagreement can be shown and not only
        flagged. One entry wherever the instance agrees with itself."""
        return list(self.types)


def metadata_rows(
    columns: Sequence[Mapping[str, Any]], rows: Iterable[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """The mandatory-fields report collapsed to one row per business object,
    component and attribute.

    Its grain is one row per attribute *per user key* — up to 25 rows for one
    attribute — and the workspace wants one row carrying the key list.
    """
    reader = reader_for(columns, METADATA_HEADERS)
    gathered: dict[tuple[str, str, str], Facts] = {}
    for row in rows:
        attribute_name = _cut(reader.get(row, "attribute_name"), "attribute_name")
        if not attribute_name:
            continue
        triple = (
            _cut(reader.get(row, "bo_name"), "bo_name"),
            _cut(reader.get(row, "component_name"), "component_name"),
            attribute_name,
        )
        gathered.setdefault(triple, Facts()).add(
            _text(reader.get(row, "required")),
            _text(reader.get(row, "data_type")),
            _text(reader.get(row, "user_key_names")),
            _cut(reader.get(row, "helper_text"), "helper_text"),
        )
    return [
        {
            "bo_name": bo_name,
            "component_name": component_name,
            "attribute_name": attribute_name,
            "required": facts.required,
            "data_type": _cut(facts.data_type(), "data_type"),
            "data_types": facts.data_types(),
            "data_type_ambiguous": len(facts.types) > 1,
            "user_key_names": facts.user_keys,
            "helper_text": facts.helper_text,
        }
        for (bo_name, component_name, attribute_name), facts in gathered.items()
    ]


# ------------------------------------------------------------------- storing
def project(
    db: Session,
    pod_id: int,
    table_name: str,
    columns: Sequence[Mapping[str, Any]],
    rows: Sequence[Mapping[str, Any]],
    batch_at: datetime | None = None,
) -> tuple[Kind, int] | None:
    """Keep what one report says about this pod's attributes, replacing what
    that report said before. Returns the kind and the row count, or None if
    the report is neither of the two.

    Another report's rows are left alone: a customer may hold several, and one
    reload must not empty the others.
    """
    kind = recognize(columns)
    if kind is None:
        return None
    model: type[PodAttributeLookup] | type[PodAttributeMetadata] = (
        PodAttributeLookup if kind == "lookup" else PodAttributeMetadata
    )
    db.execute(delete(model).where(model.pod_id == pod_id, model.table_name == table_name))
    built = lookup_rows(columns, rows) if kind == "lookup" else metadata_rows(columns, rows)
    if built:
        db.execute(
            insert(model),
            [
                {**row, "pod_id": pod_id, "table_name": table_name, "batch_at": batch_at}
                for row in built
            ],
        )
    return kind, len(built)


# ------------------------------------------------------------------ resolving
@dataclass
class Resolved:
    """What the pod says about one attribute, ready for the grid.

    `required` and `data_type` are the instance's own view and are shown
    beside the catalog's, never in place of it: the catalog's values are what
    a validation run stages (`routers/runs.py` builds its shapes from them),
    and a report must not quietly change how a load behaves.
    """

    lookups: list[str] = field(default_factory=list)
    # "component" when the lookup named this component, "setup" when it is one
    # of the pod-wide ones matched on the attribute's name alone, "" for none.
    source: str = ""
    required: bool | None = None
    data_type: str = ""
    data_types: list[str] = field(default_factory=list)
    data_type_ambiguous: bool = False
    user_key_names: list[str] = field(default_factory=list)
    helper_text: str = ""
    loaded_at: datetime | None = None

    @property
    def transformation(self) -> str:
        """What the loader does to a value of the instance's type, in words."""
        return transform.describe(self.data_type)


def _loaded_order(moment: datetime | None) -> float:
    """A sortable moment. Rows a build before a0019 could not have written, so
    a null `batch_at` only means "loaded outside a batch": it sorts oldest.
    Compared as a number because an aware and a naive datetime cannot be.
    """
    return float("-inf") if moment is None else moment.timestamp()


def _newest(rows: Iterable[PodAttributeMetadata]) -> dict[str, PodAttributeMetadata]:
    """One row per attribute: the most recently loaded, where a pod holds two
    reports of the shape."""
    best: dict[str, PodAttributeMetadata] = {}
    for row in rows:
        seen = best.get(row.attribute_name)
        if seen is None or _loaded_order(row.batch_at) >= _loaded_order(seen.batch_at):
            best[row.attribute_name] = row
    return best


def reported(
    db: Session, pod_id: int | None, bo_name: str, component_name: str
) -> dict[str, PodAttributeMetadata]:
    """Every attribute the mandatory-fields report names for this component,
    newest row per attribute.

    `resolve` answers about names the catalog already carries. This is how a
    name the catalog does *not* carry - a flexfield segment of this instance -
    is found at all (`charlie.services.registry.pod_additions`).
    """
    if pod_id is None:
        return {}
    return _newest(
        db.scalars(
            select(PodAttributeMetadata).where(
                PodAttributeMetadata.pod_id == pod_id,
                PodAttributeMetadata.bo_name == bo_name,
                PodAttributeMetadata.component_name == component_name,
            )
        )
    )


def resolve(
    db: Session,
    pod_id: int | None,
    bo_name: str,
    component_name: str,
    attribute_names: Sequence[str],
) -> dict[str, Resolved]:
    """What the pod says about each of a component's attributes.

    A pod with nothing loaded yet resolves to nothing, and the caller shows
    the catalog's values: no cell empties because a report has not been run.
    """
    if pod_id is None or not attribute_names:
        return {}
    wanted = list(attribute_names)
    out: dict[str, Resolved] = {}

    metadata = _newest(
        db.scalars(
            select(PodAttributeMetadata).where(
                PodAttributeMetadata.pod_id == pod_id,
                PodAttributeMetadata.bo_name == bo_name,
                PodAttributeMetadata.component_name == component_name,
                PodAttributeMetadata.attribute_name.in_(wanted),
            )
        )
    )
    for name, row in metadata.items():
        out[name] = Resolved(
            required=row.required,
            data_type=row.data_type,
            data_types=[str(t) for t in (row.data_types or [])],
            data_type_ambiguous=row.data_type_ambiguous,
            user_key_names=[str(k) for k in (row.user_key_names or [])],
            helper_text=row.helper_text,
            loaded_at=row.batch_at,
        )

    # Component-scoped lookups first, then the pod-wide setups for anything
    # they did not name: `LegislationCode` on `PersonName` matches all three
    # columns, while `TownOrCity`'s rows name no component at all.
    for scoped in (True, False):
        where = (
            (
                PodAttributeLookup.bo_name == bo_name,
                PodAttributeLookup.component_name == component_name,
            )
            if scoped
            else (PodAttributeLookup.bo_name == "",)
        )
        found: dict[str, set[str]] = {}
        rows = db.execute(
            select(
                PodAttributeLookup.attribute_name,
                PodAttributeLookup.code_name,
                PodAttributeLookup.batch_at,
            )
            .where(
                PodAttributeLookup.pod_id == pod_id,
                PodAttributeLookup.attribute_name.in_(wanted),
                *where,
            )
            .distinct()
        )
        for attribute_name, code_name, batch_at in rows:
            entry = out.setdefault(attribute_name, Resolved())
            if entry.source and entry.source != ("component" if scoped else "setup"):
                continue  # a component-scoped lookup already answered for it
            found.setdefault(attribute_name, set()).add(code_name)
            entry.source = "component" if scoped else "setup"
            if entry.loaded_at is None:
                entry.loaded_at = batch_at
        for attribute_name, codes in found.items():
            # Ordered, so the cell does not change between two loads of the
            # same data and `lookup` keeps meaning the first of them.
            out[attribute_name].lookups = sorted(codes)

    return out


@dataclass
class Values:
    """A page of one lookup's permitted values, and where they came from."""

    rows: list[dict[str, str]]
    total: int
    loaded_at: datetime | None


@dataclass(frozen=True)
class Code:
    """One permitted value, as a rule's author would write it."""

    value: str
    meaning: str
    enabled: bool


# The HDL attributes whose lookups a pod's miscellaneous setup is written
# from. Which lookup each one uses is the instance's business - one calls its
# assignment types `PER_ASG_TYPE` and the next calls them something else - so
# the attribute is named here and the lookup behind it is read off the pod's
# own report (`lookups_for`). Nothing here names a lookup.
ASSIGNMENT_TYPE = "AssignmentType"
ACTION_CODE = "ActionCode"


def lookups_for(db: Session, pod_id: int | None, attribute_name: str) -> list[str]:
    """Every lookup this pod binds to an attribute of this name.

    Matched the way `reports.shape` matches a header - ignoring case, spaces
    and underscores - because the report is the instance's own and may spell
    `AssignmentType` as `Assignment Type` or `ASSIGNMENT_TYPE`.
    """
    if pod_id is None or not attribute_name:
        return []
    wanted = _key(attribute_name)
    rows = db.execute(
        select(PodAttributeLookup.attribute_name, PodAttributeLookup.code_name)
        .where(PodAttributeLookup.pod_id == pod_id, PodAttributeLookup.code_name != "")
        .distinct()
    ).all()
    return sorted({code for name, code in rows if _key(name) == wanted})


def assignment_types(
    db: Session, pod_id: int | None, lookup: str = "", limit: int = 60
) -> tuple[str, list[Code]]:
    """The assignment types this instance has, and the lookup they came from.

    A worker is hired, rehired, terminated and transferred by different action
    codes depending on what kind of assignment it is - an employee's `HIRE` is
    a contingent worker's `ADD_CWK` - so the types are what a pod's setup is
    written against, and they are read from the pod rather than typed.

    `lookup` names it where the pod's report has not: an instance that does
    not bind `AssignmentType` to a lookup leaves an administrator to say which
    of its lookups holds them, and that choice is kept on the setup.
    """
    name = lookup.strip() or next(iter(lookups_for(db, pod_id, ASSIGNMENT_TYPE)), "")
    return name, codes(db, pod_id, name, limit=limit) if name else []


def lookup_types(db: Session, pod_id: int | None, limit: int = 200) -> list[str]:
    """Every lookup this pod has values for, by the name the instance calls
    it - `ACTION_TYPE`, `EMPLOYEE_CATEGORY`. What the rule editor offers to
    pick a set of codes from."""
    if pod_id is None:
        return []
    rows = db.scalars(
        select(PodAttributeLookup.code_name)
        .where(PodAttributeLookup.pod_id == pod_id, PodAttributeLookup.code_name != "")
        .group_by(PodAttributeLookup.code_name)
        .order_by(PodAttributeLookup.code_name)
        .limit(limit)
    )
    return list(rows)


def codes(
    db: Session, pod_id: int | None, code_name: str, query: str = "", limit: int = 60
) -> list[Code]:
    """The codes in one of this pod's lookups, for the chips a rule's author
    puts in their SQL.

    By the lookup rather than by an attribute: an author writing
    `action_code = 'HIRE'` is naming a value the instance defines, not a
    column of the component they happen to be writing about. Deduplicated,
    because the same code reaches an instance through several attributes and
    an author wants each one once.
    """
    if pod_id is None or not code_name:
        return []
    where = [PodAttributeLookup.pod_id == pod_id, PodAttributeLookup.code_name == code_name]
    if query:
        like = f"%{query.strip()}%"
        where.append(
            or_(PodAttributeLookup.value.ilike(like), PodAttributeLookup.meaning.ilike(like))
        )
    rows = db.execute(
        select(
            PodAttributeLookup.value,
            func.max(PodAttributeLookup.meaning),
            # The flag is the instance's own text, "Y" or "N", in every
            # dialect this runs on - so the greatest of them is "Y" where any
            # row says the code is enabled.
            func.max(PodAttributeLookup.enabled_flag),
        )
        .where(*where)
        .group_by(PodAttributeLookup.value)
        .order_by(PodAttributeLookup.value)
        .limit(limit)
    ).all()
    return [
        Code(value=r[0], meaning=r[1] or "", enabled=str(r[2] or "").strip().upper() != "N")
        for r in rows
    ]


def values(
    db: Session,
    pod_id: int | None,
    attribute_name: str,
    code_name: str = "",
    query: str = "",
    page: int = 1,
    page_size: int = 50,
) -> Values:
    """The values behind an attribute's lookups, searched and paged in SQL.

    One lookup in a real instance holds 40 629 values, so this never returns
    them all: the popup asks for a page and searches the rest where it is.
    `code_name` narrows it to one lookup where an attribute has two.
    """
    if pod_id is None or not attribute_name:
        return Values([], 0, None)
    where = [
        PodAttributeLookup.pod_id == pod_id,
        PodAttributeLookup.attribute_name == attribute_name,
    ]
    if code_name:
        where.append(PodAttributeLookup.code_name == code_name)
    if query:
        like = f"%{query.strip()}%"
        where.append(
            or_(PodAttributeLookup.value.ilike(like), PodAttributeLookup.meaning.ilike(like))
        )
    total = db.scalar(select(func.count()).select_from(PodAttributeLookup).where(*where)) or 0
    loaded_at = db.scalar(select(func.max(PodAttributeLookup.batch_at)).where(*where))
    rows = db.execute(
        select(
            PodAttributeLookup.code_name,
            PodAttributeLookup.value,
            PodAttributeLookup.meaning,
            PodAttributeLookup.enabled_flag,
            PodAttributeLookup.effective_date,
        )
        .where(*where)
        # Grouped by lookup, because an attribute may have two, then by the
        # code an analyst actually types.
        .order_by(PodAttributeLookup.code_name, PodAttributeLookup.value)
        .offset(max(page - 1, 0) * page_size)
        .limit(page_size)
    )
    return Values(
        [
            {
                "code_name": code,
                "value": value,
                "meaning": meaning,
                "enabled_flag": flag,
                "effective_date": effective,
            }
            for code, value, meaning, flag, effective in rows
        ],
        total,
        loaded_at,
    )
