"""Transform a component's Customer Data sheet into its HDL shape, and write
the .dat text for it.

The transform:
1. takes the attributes this workspace loads for the component, in order;
2. fills each from the sheet column with the same name (loosely matched);
3. fills source-key attributes from their templates, e.g.
   SourceSystemId = "{PersonNumber}_{EffectiveStartDate}" per row, where
   {Attribute} is that row's value, {Iterator} the row number and
   {<Component>} the component's name. Where the component has been told
   what this customer calls a hire, a rehire, a global transfer, a change of
   legal employer and an assignment change, {Iterator} is each person's work
   relationship instead of the row number (`services/actions`);
4. formats DATE and TIMESTAMP attributes as YYYY/MM/DD, which is what HDL
   takes, whole numbers without a trailing ".0", and a date cell as a date
   whatever the attribute is typed - Excel gives a date and a
   date-with-a-time the same cell type, so the time of day has to be there
   to be written;
5. reports what it couldn't do — missing required columns, blank required
   values, values that aren't dates — as notes, rather than failing.
"""

import io
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook

from charlie.services import actions
from charlie.services.workbook import SheetData, bad, exact, normalize

TOKEN = re.compile(r"\{([^{}]+)\}")
# The last three read a date that arrived carrying a time. The loader no
# longer writes one of its own (`format_value` keeps a date cell a date), but
# a customer's sheet can hold that text, and so can a varchar bank staged
# before it stopped - a DATE attribute has to read both back.
# Year first, or a month spelled out: these say what they mean, so they are
# tried before anything has to be worked out.
DATE_FORMATS = (
    "%Y-%m-%d",
    "%Y/%m/%d",
    "%d-%b-%Y",
    "%d-%B-%Y",
    "%Y%m%d",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M",
)
# Two numbers before a year say nothing about which one is the month: 3/4/2024
# is the 3rd of April to half the world and the 4th of March to the other
# half. The order is read off the whole column instead (`date_order`), and
# where the column settles nothing, the day comes first - which is what this
# always did.
NUMERIC_DATE = re.compile(r"^\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})\s*$")
DAY_FIRST = ("%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y")
MONTH_FIRST = ("%m/%d/%Y", "%m-%d-%Y", "%m.%d.%Y")
ORDERS = {"day": DAY_FIRST, "month": MONTH_FIRST, "": DAY_FIRST, "mixed": DAY_FIRST}
# What an analyst can say the customer's dates are written as, as the
# dropdown offers it. Reading the column works for a file that settles the
# question itself (11/23/1987 has no 23rd month); it cannot work for a file
# where every value reads both ways, and there the console used to pick day
# first and say nothing. This is the answer being given rather than guessed.
#
# One entry per order *and* separator. An analyst whose customer writes
# 31-12-2024 has to find that spelt with dashes in the list, or conclude the
# console cannot read the file - and each entry is then read exactly as it is
# written and no other way: a value in another shape is handed back as
# unreadable, with the text the customer wrote, rather than read a second way
# round, which is the whole point of having been asked. A workbook that mixes
# separators from column to column is what "work it out from the file" (the
# empty string) is for, and that still tries all of them.
#
# A named month is the one place an entry holds two patterns, because Dec and
# December are the same order written at two lengths, not two conventions.
DATE_PATTERNS: dict[str, tuple[str, ...]] = {
    # Day first.
    "DD/MM/YYYY": ("%d/%m/%Y",),
    "DD-MM-YYYY": ("%d-%m-%Y",),
    "DD.MM.YYYY": ("%d.%m.%Y",),
    "DDMMYYYY": ("%d%m%Y",),
    # Month first.
    "MM/DD/YYYY": ("%m/%d/%Y",),
    "MM-DD-YYYY": ("%m-%d-%Y",),
    "MM.DD.YYYY": ("%m.%d.%Y",),
    "MMDDYYYY": ("%m%d%Y",),
    # Year first.
    "YYYY-MM-DD": ("%Y-%m-%d",),
    "YYYY/MM/DD": ("%Y/%m/%d",),
    "YYYY.MM.DD": ("%Y.%m.%d",),
    "YYYYMMDD": ("%Y%m%d",),
    # The month named.
    "DD-MON-YYYY": ("%d-%b-%Y", "%d-%B-%Y"),
    "DD/MON/YYYY": ("%d/%b/%Y", "%d/%B/%Y"),
    "DD MON YYYY": ("%d %b %Y", "%d %B %Y"),
    "MON-DD-YYYY": ("%b-%d-%Y", "%B-%d-%Y"),
    "MON DD, YYYY": ("%b %d, %Y", "%B %d, %Y"),
}


def date_formats(order: str) -> tuple[str, ...]:
    """The patterns a date column is read with.

    A stated format is read with that and nothing else. Otherwise everything
    that says what it means is tried first, then the way round the column
    itself settled on.
    """
    stated = DATE_PATTERNS.get(order)
    if stated:
        return stated
    return (*DATE_FORMATS, *ORDERS.get(order, DAY_FIRST))


TIME_FORMATS = ("%H:%M:%S", "%H:%M", "%I:%M %p")
STAMP_FORMATS = (
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d",
    # And the same four with the date the way this console writes one, so a
    # sheet holding what an earlier .dat carried still reads.
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%dT%H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%Y/%m/%d",
)
# Fusion has no boolean: HDL ships Y/N, so that is what is stored and sent.
TRUE = {"y", "yes", "true", "t", "1"}
FALSE = {"n", "no", "false", "f", "0"}


@dataclass(frozen=True)
class Attr:
    name: str
    data_type: str
    required: bool
    # The sheet column that fills it, where that is not its own name. A
    # descriptive flexfield is why this exists: the attribute is called what
    # the instance calls the segment and the customer's sheet is called what
    # the customer calls it, and nothing but a mapping joins the two
    # (`charlie.routers.journey.set_flexfields`).
    source: str = ""


@dataclass
class Result:
    headers: list[str]
    rows: list[list[str]]
    notes: list[str] = field(default_factory=list)


# How this console writes a date, and the spellings it reads one back from.
# Oracle HCM Data Loader takes YYYY/MM/DD, and that is what every .dat built
# from here carries - for a TIMESTAMP attribute as much as a DATE one, with
# no time of day written for either (`format_value`). YYYY-MM-DD is what it
# wrote before, and is still in the staged rows and stored workbooks of every
# transform run until then, so it is read back as well - which costs nothing
# and saves re-transforming a workspace to open it.
HDL_DATE = "YYYY/MM/DD"
_READ_BACK = ("%Y/%m/%d", "%Y-%m-%d")


def hdl_date(day: date) -> str:
    """A date as a .dat line spells it.

    Written out by hand rather than with strftime, whose %Y pads a year of
    fewer than four digits differently from one platform to the next. Oracle
    writes 4712-12-31 for the end of time and customers' files carry worse,
    so the spelling may not depend on where the console happens to run.
    """
    return f"{day.year:04d}/{day.month:02d}/{day.day:02d}"


def read_hdl_date(text: str) -> date:
    """A date this console wrote, back again.

    Raises ValueError for anything else, which is how the caller knows to
    keep the text aside as unreadable rather than silently staging a NULL
    (`charlie.services.customer_data.as_type`).
    """
    for fmt in _READ_BACK:
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"{text!r} is not a date in {HDL_DATE}")


def read_hdl_stamp(text: str) -> datetime:
    """What a timestamp column holds, back again.

    The pair of the TIMESTAMP branch of `format_value`, which writes a day:
    that reads back as the day at midnight, which is what was written. Rows
    staged before carry a time after the date, and are read as they stand
    rather than cut down to a day the column never held - so the staged
    column keeps what it has until its component is transformed again.

    Either way the date leads, so putting its separators back is enough to
    hand the whole thing to `fromisoformat`, which already knows the fraction
    of a second and the offset. Raises ValueError for anything else, which is
    how the caller knows to keep the text aside as unreadable rather than
    silently staging a NULL (`charlie.services.customer_data.as_type`).
    """
    return datetime.fromisoformat(text[:10].replace("/", "-") + text[10:])


def date_cell(value: Any) -> date | None:
    """The date a cell holds, where a date is all it holds.

    Excel has one cell type for a date and for a date with a time, and
    openpyxl hands back a `datetime` for both: a cell showing 15/01/2024
    arrives as that day at midnight exactly. Taking it as a date is what
    keeps the console from inventing a time of day nobody typed.

    A time that is really in the sheet is not one of these, and neither is a
    value carrying a zone - no spreadsheet writes one, and it cannot be
    dropped without losing what it says. A `date` is already what it is and
    comes back unchanged.
    """
    if isinstance(value, datetime):
        return value.date() if value.tzinfo is None and value.time() == time() else None
    return value if isinstance(value, date) else None


def _trimmed(value: Any) -> str:
    """A cell as the transformation file spells it: text, surrounding spaces
    gone. Not case-folded - HDL codes are case-sensitive, and `hire` is not
    `HIRE`."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    # The one spelling a date has anywhere here, so the file is written
    # against the date the console shows and not against a midnight nobody
    # typed - keyed on "2024-01-15 00:00:00" it matched nothing.
    if (day := date_cell(value)) is not None:
        return hdl_date(day)
    return str(value).strip()


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def date_order(values: Iterable[Any]) -> str:
    """Which of a column's first two numbers is the month, read off the column.

    One value can settle it for all of them: 11/23/1987 has no 23rd month, so
    that column is month first and 1/6/1969 in it is the 6th of January. This
    is how a column of US dates is read correctly without anyone being asked,
    and how a column of European ones keeps being read as it always was.

    Returns "day", "month", "" when nothing in the column says, or "mixed"
    when values disagree - which is a column holding two conventions at once,
    and a thing to be told about rather than guessed through.
    """
    day = month = False
    for value in values:
        if isinstance(value, datetime | date):
            continue  # a real date carries no ambiguity to resolve
        found = NUMERIC_DATE.match(str(value if value is not None else ""))
        if not found:
            continue
        first, second = int(found.group(1)), int(found.group(2))
        day = day or first > 12
        month = month or second > 12
    if day and month:
        return "mixed"
    return "day" if day else "month" if month else ""


def format_value(value: Any, data_type: str, order: str = "") -> tuple[str, bool]:
    """The value as HDL text, and whether it was readable for its type.

    `order` is either what the column's own values said about day-first or
    month-first (`date_order`), which only matters for a date written as two
    numbers and a year, or one of `DATE_PATTERNS` - the format an analyst
    said this customer's files are written in, which is read as given.
    """
    if value is None:
        return "", True
    if data_type == "DATE":
        if isinstance(value, datetime):
            return hdl_date(value.date()), True
        if isinstance(value, date):
            return hdl_date(value), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in date_formats(order):
            try:
                return hdl_date(datetime.strptime(text, fmt).date()), True
            except ValueError:
                continue
        return text, False
    if data_type == "TIMESTAMP":
        # The day, exactly as a DATE attribute gets it: no time of day is
        # written. The cell behind one of these is a date, and the midnight
        # openpyxl hands back with it is not an instant anybody typed - so
        # writing it out put a time into a field a date was asked for. A time
        # of day a sheet really does mean is what a TIME attribute is for,
        # and that branch below still keeps it.
        if isinstance(value, datetime):
            return hdl_date(value.date()), True
        if isinstance(value, date):
            return hdl_date(value), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in STAMP_FORMATS:
            try:
                return hdl_date(datetime.strptime(text, fmt).date()), True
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
    # A date, for an attribute that never said it held dates (`date_cell`).
    # Written as "2024-01-15 00:00:00" it invented a time of day nobody
    # typed and loaded it into Fusion that way: a DATE attribute read the
    # time back off again, but a varchar one kept it, and so did a source
    # key built from it.
    if (day := date_cell(value)) is not None:
        return hdl_date(day), True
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
    "DATE": f"Formatted as a date, {HDL_DATE}",
    "TIMESTAMP": f"Formatted as a date, {HDL_DATE} — no time of day",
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
        if exact(name) == exact(component):
            return component
        if name == "MERGE":
            return "MERGE"
        return row.get(exact(name), "")

    return TOKEN.sub(swap, template)


def _date_orders(
    column: dict[str, int],
    types: dict[str, str],
    sheet: SheetData,
    maps: dict[tuple[str, str], str],
    names: dict[str, str],
    stated: str = "",
) -> dict[str, str]:
    """Each date column's order, with the sheet standing in for a column whose
    own values settle nothing.

    A sheet is written by one person to one convention, so a column of
    01/02/2024 and 03/04/2024 is read the way the rest of the file is rather
    than by a coin toss. A column that contradicts itself keeps saying so and
    is not covered up by the others.
    """

    def values(header: str) -> list[Any]:
        position = column[header]
        out: list[Any] = []
        for raw in sheet.rows:
            value = raw[position] if position < len(raw) else None
            # What the pod maps the value to is what gets read, so that is
            # what the order has to be taken from.
            mapped = maps.get((names.get(header, header), _trimmed(value)))
            out.append(mapped if mapped is not None else value)
        return out

    dates = [h for h in column if types.get(h) == "DATE"]
    # Told, rather than read: every date column is in the format the analyst
    # said this customer writes, and nothing is inferred from the values.
    if stated in DATE_PATTERNS:
        return {header: stated for header in dates}
    own = {header: date_order(values(header)) for header in dates}
    whole = date_order([v for header in dates for v in values(header)])
    return {
        header: order if order else (whole if whole != "mixed" else "")
        for header, order in own.items()
    }


def _template_order(templates: dict[str, str]) -> tuple[list[str], list[str]]:
    """The order to fill the templated attributes in, and the ones in a cycle.

    A source key may name another attribute a source key fills - the whole
    point of SourceSystemOwner and SourceSystemId is that the second is built
    from the first - so the one it names has to be filled before it is read,
    or it reads as blank.

    A template naming its *own* attribute is not a cycle: `{PersonNumber}`
    inside PersonNumber's template means the value that came in on the sheet,
    which is how a key is prefixed. So an attribute never waits for itself.

    A real cycle cannot be filled at all. Those attributes come back in the
    second list, for the caller to leave empty and say so.
    """
    waiting = {
        key: ({exact(t) for t in TOKEN.findall(value)} & set(templates)) - {key}
        for key, value in templates.items()
    }
    order: list[str] = []
    while waiting:
        ready = sorted(key for key, on in waiting.items() if not (on & waiting.keys()))
        if not ready:
            return order, sorted(waiting)
        order.extend(ready)
        for key in ready:
            del waiting[key]
    return order, []


def _read_from(
    attributes: list[Attr],
    fills: dict[str, str],
    column: dict[str, int],
    wanted: tuple[str, ...],
) -> str:
    """The header a count is read from: the first of `wanted` this sheet
    fills, by the header that fills it, or "" where it fills none.

    An attribute first, because what fills it may be a column of the
    customer's own naming (a mapped flexfield), and the sheet's own header
    after it, because a column can be in the file without the template
    carrying an attribute for it. Loosely matched both ways: an instance that
    writes `Action Code` means `ActionCode`, and this is our own name being
    looked for rather than a customer's column being claimed.
    """
    for name in wanted:
        for attr in attributes:
            if normalize(attr.name) == normalize(name) and fills[exact(attr.name)] in column:
                return fills[exact(attr.name)]
        for header in column:
            if normalize(header) == normalize(name):
                return header
    return ""


def _listed(items: Iterable[str], most: int = 8) -> str:
    """A handful of things a note names, and how many it did not.

    A sheet can hold a thousand of anything, and a note that names them all
    is a note nobody reads to the end of.
    """
    shown = list(items)
    said = ", ".join(shown[:most])
    return said if len(shown) <= most else f"{said}, and {len(shown) - most} more"


def _count_notes(
    count: actions.Count,
    labels: dict[str, str],
    action_at: str,
    person_at: str,
    when_at: str,
) -> list[str]:
    """What the count could not know, in the order it matters.

    Every one of these is a .dat that loads: the keys are built, the file is
    whole, and the relationships it names are not the customer's. So each is
    a sentence, and the sentence says what to do about it
    (`services/actions`).
    """
    action = labels.get(action_at, action_at)
    person = labels.get(person_at, person_at)
    said: list[str] = []
    # Every action the three boxes do not name, counted inside the
    # relationship its row belongs to - which is the right reading for a
    # hire, a termination or a leave, and the wrong one for a rehire or a
    # transfer spelt a way nobody typed. Only this says which it was, and
    # since a hire and an assignment change are no longer asked for
    # (`services/actions`), their words belong on this list rather than
    # being somewhere to go and fix.
    if count.unnamed:
        shown = _listed(f"{code} ({_plural(rows, 'row')})" for code, rows in count.unnamed.items())
        more = (
            f" A further {_plural(count.unnamed_over, 'row')} hold actions past the first "
            f"{actions.MAX_UNNAMED} different ones, which were not kept: a column of free text "
            "is not a column of action codes."
            if count.unnamed_over
            else ""
        )
        said.append(
            f"{action} holds {_plural(len(count.unnamed), 'action')} none of the action codes "
            f"names ({shown}). Each was counted inside the relationship its row belongs to, "
            "which is right for a hire, a termination or a leave; name any that open the next "
            f"one - a rehire, a global transfer, a change of legal employer.{more}"
        )
    # An empty cell is not an unnamed code: there is no word to go and name,
    # so the dialog cannot fix it and nothing else would ever mention it.
    if count.blank:
        said.append(
            f"{action} is empty in {_plural(count.blank, 'row')}, so nothing there said whether "
            "a relationship was opened. Each was counted inside the one its row belongs to; a "
            "rehire or a transfer written as a blank cell is counted as neither."
        )
    if count.personless:
        said.append(
            f"No {person} in {_plural(count.personless, 'row')}: with no person there is no "
            "history to count a row in, so every one of them was counted in the same nameless "
            "history and the keys built from them identify nobody. Fill the person number in "
            "and transform again."
        )
    # The count follows the sheet, because a row is numbered as it is read
    # and it is read where the sheet put it. A sheet sorted newest first
    # therefore numbers a career backwards, and the dates are the only thing
    # that says so.
    if count.backwards:
        total = sum(count.backwards.values())
        verb = "has" if len(count.backwards) == 1 else "have"
        said.append(
            f"{_plural(len(count.backwards), 'person')} {verb} rows out of date order by "
            f"{labels.get(when_at, when_at)} ({_listed(count.backwards)}), "
            f"{_plural(total, 'row')} in all. {{Iterator}} counts each person's rows in the "
            "order the sheet holds them, so the relationships those rows were numbered into "
            f"are not the ones their history gives. Sort the sheet by {person} and "
            f"{labels.get(when_at, when_at)}, then transform again."
        )
    return said


def transform(
    component: str,
    attributes: list[Attr],
    sheet: SheetData,
    source_keys: list[dict[str, str]],
    mapping: dict[tuple[str, str], str] | None = None,
    date_format: str = "",
    action_codes: Mapping[str, Any] | None = None,
    action_columns: Mapping[str, Any] | None = None,
) -> Result:
    """`mapping` is what the pod's transformation file says a value becomes,
    keyed by the attribute's name and the customer's text
    (`services/value_maps`). It is applied to the raw cell, before the value
    is formatted for its type: a mapping is what the value should have been,
    so `15/01/2024` mapped to `2024-01-15` must then be read as a date.
    Defaulting to none leaves every other caller transforming as before.

    `date_format` is what the analyst said this customer's dates are written
    as, one of `DATE_PATTERNS`. Given, it is read as given and nothing is
    inferred; left empty, the column settles its own order as it always did.

    `action_codes` is what this customer calls a hire, a rehire, a global
    transfer, a change of legal employer and an assignment change
    (`services/actions`). They are the workspace's: one extract is written
    by one legacy system, so a hire is the same word on every tab of it.
    Named, they are what `{Iterator}` counts: each person's work
    relationship, the count moving on where an action opens the next one.
    Named for nothing - which is what a workspace means until somebody fills
    the dialog in - `{Iterator}` is the row's position in the sheet, as it
    always was.

    `action_columns` is which column *this* component holds the action in.
    Empty, the usual names are looked for (`actions.ACTION_ATTRIBUTES`),
    which is what a component means until somebody chooses - one tab writes
    ActionCode and the next writes ACTION_TYPE. What the count starts again
    for is not asked: it is the person number, on every component, because a
    work relationship belongs to a person.
    """
    # Exactly as written, both sides: a column fills an attribute when it is
    # that attribute's name, not when it looks like it (`workbook.exact`).
    column = {exact(h): i for i, h in enumerate(sheet.headers) if h}
    # METADATA and the component's own name address the block itself
    # (see DatShape), so neither fills an attribute of that name. METADATA is
    # HDL's own marker rather than a name anybody typed, so it is recognised
    # however it is cased.
    reserved = {exact(component)}
    templates = {
        exact(k["key"]): k["value"]
        for k in source_keys
        if exact(k.get("key", "")) not in reserved and exact(k.get("key", "")).upper() != "METADATA"
    }
    notes: list[str] = []
    # The attribute by its own name, which is also the header that fills it.
    names = {exact(a.name): a.name for a in attributes}
    maps = mapping or {}

    # Where each attribute is filled from: the column it was mapped to, or
    # the one that shares its name.
    fills = {exact(a.name): exact(a.source or a.name) for a in attributes}
    # And the other way about: what each column is filling. A value is read,
    # formatted and reported by the attribute it feeds, which is the same
    # thing as the column it is in only where nothing was mapped.
    filled_by = {fills[exact(a.name)]: a for a in attributes}
    labels = {header: a.name for header, a in filled_by.items()}

    for attr in attributes:
        key = exact(attr.name)
        if attr.required and fills[key] not in column and key not in templates:
            notes.append(f"Required attribute {attr.name} has no column in the sheet.")

    # Settled once: it follows from the templates, not from the data.
    filling, cycled = _template_order(templates)
    if cycled:
        notes.append(
            f"{_plural(len(cycled), 'source key')} are built from each other and from "
            f"nothing else ({', '.join(names.get(k, k) for k in cycled)}), so none of "
            "them could be filled. Break the loop in the Source Keys editor."
        )
    # A token naming nothing - a misspelt attribute, or one whose column is
    # not in this sheet - fills as blank, which is the one way a source key
    # goes wrong without saying anything. So it says something.
    known = {"Iterator", "MERGE", component}
    for key in sorted(templates):
        unknown = sorted(
            token
            for token in {t for t in TOKEN.findall(templates[key])}
            if token not in known
            and exact(token) != exact(component)
            and exact(token) not in column
            and exact(token) not in templates
        )
        if unknown:
            named = ", ".join(f"{{{token}}}" for token in unknown)
            notes.append(
                f"The source key for {names.get(key, key)} names {named}, which is neither "
                "a column in the sheet nor another source key, so it fills as blank."
            )

    unreadable: dict[str, int] = {}
    blank_required: dict[str, int] = {}
    rows: list[list[str]] = []
    types = {header: a.data_type for header, a in filled_by.items()}
    # Which way round each date column is written, settled before a single
    # value is read, because one row cannot tell and the column can.
    orders = _date_orders(column, types, sheet, maps, labels, date_format)
    if date_format in DATE_PATTERNS and orders:
        notes.append(f"Dates were read as {date_format}, as set for this workspace.")
    for header, order in orders.items():
        if order == "mixed":
            notes.append(
                f"{labels.get(header, header)} holds dates written both ways round; "
                "the ones that are not day first could not be read."
            )
        elif order == "month":
            notes.append(f"Dates in {labels.get(header, header)} were read month first.")

    # What {Iterator} counts. Told what this customer calls a hire, a
    # rehire, a global transfer, a change of legal employer and an
    # assignment change, it counts each person's work relationship: a rehire
    # or either transfer opens the next one and an assignment change happens
    # inside the one it is already in, so the sheet's row numbers are not
    # what tells one of a person's relationships from another
    # (`services/actions`). Told nothing - which is every component until
    # somebody fills the dialog in - it is the row's position, as it was.
    told = actions.of(action_codes)
    chosen = actions.columns_of(action_columns)
    # Where this component holds the action: what it was told to read, or the
    # usual names. A column chosen and not in the sheet is reported rather
    # than swapped for a guess - the guess is what choosing replaced. What
    # the count starts again for is the person number wherever it is taken.
    for_action = actions.looked_for(chosen.action, actions.ACTION_ATTRIBUTES)
    for_person = actions.PERSON_ATTRIBUTES
    counted_by = "Iterator" in {t for value in templates.values() for t in TOKEN.findall(value)}
    action_at = person_at = when_at = ""
    count: actions.Count | None = None
    if actions.named(told):
        action_at = _read_from(attributes, fills, column, for_action)
        person_at = _read_from(attributes, fills, column, for_person)
        # Not asked for and not required: where the sheet happens to carry
        # an effective date, it is read alongside the action to check that
        # the rows run the way the history does. A sheet that carries none
        # is counted exactly as before and says nothing about its order,
        # because nothing in it says anything about its order.
        when_at = _read_from(attributes, fills, column, actions.EFFECTIVE_ATTRIBUTES)
        missing = [
            " or ".join(wanted)
            for wanted, found in ((for_action, action_at), (for_person, person_at))
            if not found
        ]
        if missing:
            # The answer was given and could not be used, which is worth more
            # than a .dat quietly keyed by row number.
            notes.append(
                f"The action codes could not be read for {component}: the sheet has no "
                f"{' column and no '.join(missing)} column. {{Iterator}} is the row number."
            )
        elif not counted_by:
            notes.append(
                f"Action codes are named for this workspace — {actions.said(told)} — but no "
                f"source key of {component} uses {{Iterator}}, so nothing counts them."
            )
        else:
            count = actions.counting(told)
            notes.append(
                "{Iterator} counts each person's work relationship, read from "
                f"{labels.get(action_at, action_at)} per {labels.get(person_at, person_at)}: "
                f"{actions.said(told)}."
            )
    for index, raw in enumerate(sheet.rows, start=1):
        # Every value in the row by normalised header, formatted for its type.
        by_name: dict[str, str] = {}
        for header, position in column.items():
            value = raw[position] if position < len(raw) else None
            # What the pod says this value should have been. A value the file
            # does not name, or names with nothing to map to, is loaded
            # unchanged rather than blanked: a half-filled sheet must not
            # destroy data.
            mapped = maps.get((labels.get(header, header), _trimmed(value)))
            source = mapped if mapped is not None else value
            text, ok = format_value(source, types.get(header, "VARCHAR"), orders.get(header, ""))
            if not ok:
                unreadable[header] = unreadable.get(header, 0) + 1
            by_name[header] = text
        # Read off the row's own columns, before a template has filled
        # anything: what a person's relationships are numbered by cannot
        # itself be built from the number.
        counted = (
            index
            if count is None
            else count.at(
                by_name.get(person_at, ""),
                by_name.get(action_at, ""),
                by_name.get(when_at, ""),
            )
        )
        # In dependency order, and written back as each one is filled: a
        # source key that names another is reading the filled value, and so
        # is every later reference. An attribute that has both a column and a
        # template must not be two different values in the same row - the
        # .dat carrying `P100023` while the id built from it says `100023`
        # is a key that identifies nothing.
        for key in filling:
            by_name[key] = fill_template(templates[key], by_name, counted, component)
        for key in cycled:
            by_name[key] = ""
        out: list[str] = []
        for attr in attributes:
            value = by_name.get(fills[exact(attr.name)], "")
            if attr.required and not value:
                blank_required[attr.name] = blank_required.get(attr.name, 0) + 1
            out.append(value)
        rows.append(out)

    # What the count read and could not be sure of: an action nobody named,
    # an empty one, a row with no person, a history the sheet holds the wrong
    # way round. Every one of them is a .dat that loads and keys nothing.
    if count is not None:
        notes.extend(_count_notes(count, labels, action_at, person_at, when_at))
    for header, bad_dates in unreadable.items():
        label = labels.get(header, header)
        notes.append(f"{_plural(bad_dates, 'value')} in {label} could not be read as a date.")
    for name, blanks in blank_required.items():
        verb = "has" if blanks == 1 else "have"
        notes.append(f"{_plural(blanks, 'row')} {verb} no {name}, which is required.")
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
    """The two fields of an HDL block that are not attributes: the entity, and
    the action each data line starts with. Both are chosen in the Source Keys
    editor under reserved names — the component's own name for the entity,
    METADATA for the action — and both fall back to what HDL loads by default.

    The entity is on every line of the block, not only the first:

        METADATA|<entity>|<attrs…>
        <action>|<entity>|<values…>
    """

    entity: str
    action: str


def dat_shape(component: str, source_keys: list[dict[str, str]]) -> DatShape:
    chosen = {exact(k.get("key", "")): k.get("value", "") for k in source_keys}

    def resolve(key: str, default: str) -> str:
        # Through fill_template so {Worker} and {MERGE} keep meaning what they
        # mean everywhere else in the editor; there is no row to read, so an
        # attribute token resolves empty and falls back.
        value = fill_template(chosen.get(exact(key), ""), {}, 1, component).strip()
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
    # The entity is on every line, not only the METADATA one. Oracle's format
    # is METADATA|<entity>|<attrs…> and <action>|<entity>|<values…> - "the
    # MERGE line uses the same pattern with MERGE in place of METADATA" - so a
    # data line without it is one field short of the header it belongs to, and
    # HDL reads the file by position.
    lines.extend(
        f"{shape.action}|{shape.entity}|" + "|".join(escape(v) for v in row) for row in rows
    )
    return lines


def rows_from_xlsx(data: bytes) -> tuple[list[str], list[list[str]]]:
    """Read back a transformed workbook this module wrote."""
    from charlie.services.workbook import read_shapes, read_sheet

    sheet = read_shapes(data)[0]
    content = read_sheet(data, sheet.name)
    return content.headers, [["" if v is None else str(v) for v in row] for row in content.rows]
