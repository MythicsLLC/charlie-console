"""Transform a component's Customer Data sheet into its HDL shape, and write
the .dat text for it.

The transform:
1. takes the attributes this workspace loads for the component, in order;
2. fills each from the sheet column with the same name (loosely matched);
3. fills source-key attributes from their templates, e.g.
   SourceSystemId = "{PersonNumber}_{EffectiveStartDate}" per row, where
   {Attribute} is that row's value, {Iterator} the row number and
   {<Component>} the component's name;
4. formats DATE attributes as YYYY-MM-DD (the catalog's transformation) and
   whole numbers without a trailing ".0";
5. reports what it couldn't do — missing required columns, blank required
   values, values that aren't dates — as notes, rather than failing.
"""

import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook

from charlie.services.workbook import SheetData, bad, normalize

TOKEN = re.compile(r"\{([^{}]+)\}")
# The last three read a date that arrived carrying a time: an Excel date
# cell lands in a varchar bank as "2024-01-15 00:00:00", and a DATE
# attribute has to read it back after that round trip.
DATE_FORMATS = (
    "%Y-%m-%d",
    "%Y/%m/%d",
    "%d-%b-%Y",
    "%d/%m/%Y",
    "%Y%m%d",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M",
)
TIME_FORMATS = ("%H:%M:%S", "%H:%M", "%I:%M %p")
STAMP_FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d")
# Fusion has no boolean: HDL ships Y/N, so that is what is stored and sent.
TRUE = {"y", "yes", "true", "t", "1"}
FALSE = {"n", "no", "false", "f", "0"}


@dataclass(frozen=True)
class Attr:
    name: str
    data_type: str
    required: bool


@dataclass
class Result:
    headers: list[str]
    rows: list[list[str]]
    notes: list[str] = field(default_factory=list)


def _trimmed(value: Any) -> str:
    """A cell as the transformation file spells it: text, surrounding spaces
    gone. Not case-folded - HDL codes are case-sensitive, and `hire` is not
    `HIRE`."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def format_value(value: Any, data_type: str) -> tuple[str, bool]:
    """The value as HDL text, and whether it was readable for its type."""
    if value is None:
        return "", True
    if data_type == "DATE":
        if isinstance(value, datetime):
            return value.date().isoformat(), True
        if isinstance(value, date):
            return value.isoformat(), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in DATE_FORMATS:
            try:
                return datetime.strptime(text, fmt).date().isoformat(), True
            except ValueError:
                continue
        return text, False
    if data_type == "TIMESTAMP":
        if isinstance(value, datetime):
            return value.isoformat(sep=" "), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in STAMP_FORMATS:
            try:
                return datetime.strptime(text, fmt).isoformat(sep=" "), True
            except ValueError:
                continue
        return text, False
    if data_type == "TIME":
        if isinstance(value, datetime):
            return value.time().isoformat(), True
        if isinstance(value, time):
            return value.isoformat(), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in TIME_FORMATS:
            try:
                return datetime.strptime(text, fmt).time().isoformat(), True
            except ValueError:
                continue
        return text, False
    if data_type == "NUMBER":
        text = str(value).strip().replace(",", "")
        if not text:
            return "", True
        try:
            return format(Decimal(text), "f"), True
        except InvalidOperation:
            return str(value).strip(), False
    if data_type == "FLAG":
        text = str(value).strip().lower()
        if not text:
            return "", True
        if text in TRUE:
            return "Y", True
        if text in FALSE:
            return "N", True
        return str(value).strip(), False
    if isinstance(value, float) and value.is_integer():
        return str(int(value)), True
    if isinstance(value, datetime):
        return value.isoformat(sep=" "), True
    return str(value).strip(), True


# What `format_value` above does to a value, in words, per data type. The
# workspace's Transform cell is generated from this rather than stored, so a
# cell can never describe a transformation the loader does not perform: the
# seeded text it replaces claimed values were trimmed, and nothing trims them.
# A type absent here is one `format_value` passes through unchanged (VARCHAR,
# CLOB, BLOB and a blank type), and its cell stays empty.
DESCRIPTIONS: dict[str, str] = {
    "DATE": "Formatted as a date, YYYY-MM-DD",
    "TIMESTAMP": "Formatted as a timestamp, YYYY-MM-DD HH:MM:SS",
    "TIME": "Formatted as a time, HH:MM:SS",
    "NUMBER": "Written as a plain number: thousands separators removed, no trailing .0",
    "FLAG": "Written as Y or N",
}


def describe(data_type: str) -> str:
    """The transformation this data type gets, in words, or "" for none."""
    return DESCRIPTIONS.get((data_type or "").strip().upper(), "")


def fill_template(template: str, row: dict[str, str], index: int, component: str) -> str:
    def swap(match: re.Match[str]) -> str:
        name = match.group(1)
        if name == "Iterator":
            return str(index)
        if normalize(name) == normalize(component):
            return component
        if name == "MERGE":
            return "MERGE"
        return row.get(normalize(name), "")

    return TOKEN.sub(swap, template)


def transform(
    component: str,
    attributes: list[Attr],
    sheet: SheetData,
    source_keys: list[dict[str, str]],
    mapping: dict[tuple[str, str], str] | None = None,
) -> Result:
    """`mapping` is what the pod's transformation file says a value becomes,
    keyed by the attribute's name and the customer's text
    (`services/value_maps`). It is applied to the raw cell, before the value
    is formatted for its type: a mapping is what the value should have been,
    so `15/01/2024` mapped to `2024-01-15` must then be read as a date.
    Defaulting to none leaves every other caller transforming as before.
    """
    column = {normalize(h): i for i, h in enumerate(sheet.headers) if h}
    # METADATA and the component's own name address the block itself
    # (see DatShape), so neither fills an attribute of that name.
    reserved = {"metadata", normalize(component)}
    templates = {
        normalize(k["key"]): k["value"]
        for k in source_keys
        if normalize(k.get("key", "")) not in reserved
    }
    notes: list[str] = []
    # The attribute's real name by its normalised one: the sheet's headers are
    # matched loosely, but a mapping names the attribute as the catalog spells
    # it, which is what the template wrote in its Attribute column.
    names = {normalize(a.name): a.name for a in attributes}
    maps = mapping or {}

    for attr in attributes:
        key = normalize(attr.name)
        if attr.required and key not in column and key not in templates:
            notes.append(f"Required attribute {attr.name} has no column in the sheet.")

    unreadable: dict[str, int] = {}
    blank_required: dict[str, int] = {}
    rows: list[list[str]] = []
    for index, raw in enumerate(sheet.rows, start=1):
        # Every value in the row by normalised header, formatted for its type.
        by_name: dict[str, str] = {}
        types = {normalize(a.name): a.data_type for a in attributes}
        for header, position in column.items():
            value = raw[position] if position < len(raw) else None
            # What the pod says this value should have been. A value the file
            # does not name, or names with nothing to map to, is loaded
            # unchanged rather than blanked: a half-filled sheet must not
            # destroy data.
            mapped = maps.get((names.get(header, header), _trimmed(value)))
            source = mapped if mapped is not None else value
            text, ok = format_value(source, types.get(header, "VARCHAR"))
            if not ok:
                unreadable[header] = unreadable.get(header, 0) + 1
            by_name[header] = text
        out: list[str] = []
        for attr in attributes:
            key = normalize(attr.name)
            if key in templates:
                value = fill_template(templates[key], by_name, index, component)
            else:
                value = by_name.get(key, "")
            if attr.required and not value:
                blank_required[attr.name] = blank_required.get(attr.name, 0) + 1
            out.append(value)
        rows.append(out)

    for header, count in unreadable.items():
        label = names.get(header, header)
        notes.append(f"{_plural(count, 'value')} in {label} could not be read as a date.")
    for name, count in blank_required.items():
        verb = "has" if count == 1 else "have"
        notes.append(f"{_plural(count, 'row')} {verb} no {name}, which is required.")
    return Result(headers=[a.name for a in attributes], rows=rows, notes=notes)


def to_xlsx(component: str, result: Result) -> bytes:
    book = Workbook(write_only=True)
    sheet = book.create_sheet(title=re.sub(r"[\[\]:*?/\\]", "_", component)[:31] or "Sheet1")
    sheet.append(result.headers)
    for row in result.rows:
        sheet.append(row)
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def escape(value: str) -> str:
    """HDL's escape character is a backslash; delimiters and it must be escaped."""
    value = value.replace("\r", " ").replace("\n", " ")
    return value.replace("\\", "\\\\").replace("|", "\\|")


@dataclass(frozen=True)
class DatShape:
    """The two fields of an HDL block that are not attributes: the entity in
    METADATA|<entity>|<attrs…> and the action starting each <action>|<values…>
    line. Both are chosen in the Source Keys editor under reserved names — the
    component's own name for the entity, METADATA for the action — and both
    fall back to what HDL loads by default."""

    entity: str
    action: str


def dat_shape(component: str, source_keys: list[dict[str, str]]) -> DatShape:
    chosen = {normalize(k.get("key", "")): k.get("value", "") for k in source_keys}

    def resolve(key: str, default: str) -> str:
        # Through fill_template so {Worker} and {MERGE} keep meaning what they
        # mean everywhere else in the editor; there is no row to read, so an
        # attribute token resolves empty and falls back.
        value = fill_template(chosen.get(normalize(key), ""), {}, 1, component).strip()
        if not value:
            return default
        if "|" in value:
            raise bad(f"{key} cannot contain | — it would add a column to the .dat.")
        return value

    return DatShape(entity=resolve(component, component), action=resolve("METADATA", "MERGE"))


def dat_lines(
    component: str,
    headers: list[str],
    rows: list[list[str]],
    shape: DatShape | None = None,
) -> list[str]:
    shape = shape or DatShape(component, "MERGE")
    lines = [f"METADATA|{shape.entity}|{'|'.join(headers)}"]
    lines.extend(f"{shape.action}|" + "|".join(escape(v) for v in row) for row in rows)
    return lines


def rows_from_xlsx(data: bytes) -> tuple[list[str], list[list[str]]]:
    """Read back a transformed workbook this module wrote."""
    from charlie.services.workbook import read_shapes, read_sheet

    sheet = read_shapes(data)[0]
    content = read_sheet(data, sheet.name)
    return content.headers, [["" if v is None else str(v) for v in row] for row in content.rows]
