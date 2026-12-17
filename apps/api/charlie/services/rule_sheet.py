"""The rule library as a spreadsheet: the tracker somebody tests against.

A rule bundle (`charlie.services.rule_bundle`) is a file for another
*console*: JSON, exact, round-trippable, and unreadable to the person whose
job is to work through four hundred checks and say which ones have been
tried. This is the other file, for a person. One sheet, one row per rule,
one column per thing somebody filters or sorts by - module, business object,
component, what the rule is called, what it does to the load, what it
compares against - and four empty columns at the end that are nobody's but
the tester's: tested on, tested by, outcome, notes.

What that buys: the sheet is the tracker. It is downloaded, filled in down
the right-hand side, and circulated - and because the first columns are the
catalog's own words, it sorts and filters into "everything on Worker that
nobody has tried" without anybody writing a formula.

The SQL is in it, last, because it is the one column that is three hundred
characters wide and the one a reader wants only after the name has not
answered their question. Nothing here carries a customer's rows: a rule is
its own text, which is what makes the library something a team can send
around.

Every cell goes in as a value and never as a formula (`workbook.cell`): the
descriptions and reasons are free text somebody typed, and a file leaving
this console with a live `=cmd|...` in it would be this console's fault.
"""

import io
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime

from openpyxl import Workbook
from openpyxl.utils import get_column_letter

from charlie.models import Rule, RuleScope, RuleSeverity, RuleStatus
from charlie.services import binds as bind_vars
from charlie.services import workbook

SHEET = "Validation rules"

# One column per question somebody arrives with. The first three are the
# catalog, because that is what the sheet is filtered by; the last four are
# blank on purpose.
HEADERS: tuple[str, ...] = (
    "Module",
    "Business object",
    "Component",
    "Applies to",
    "Rule ID",
    "Rule name",
    "Description",
    "Validation type",
    "Rejects records",
    "Reason shown",
    "Bind variables",
    "Status",
    "Written by",
    "Last tested",
    "Last tested by",
    "Used in workspaces",
    "Last changed",
    "SQL",
    # The tester's own columns. Empty, and last, so filling the sheet in is
    # typing down one edge of it rather than hunting across a row.
    "Tested? (Y/N)",
    "Tested on",
    "Tested by",
    "Notes",
)

# How wide each column opens. Excel's default of 8.43 characters makes a
# sheet of names nobody can read without dragging twenty edges, and the
# point of this file is that it opens ready to work in.
WIDTHS: tuple[int, ...] = (
    16,  # Module
    18,  # Business object
    20,  # Component
    26,  # Applies to
    9,  # Rule ID
    38,  # Rule name
    48,  # Description
    15,  # Validation type
    15,  # Rejects records
    40,  # Reason shown
    34,  # Bind variables
    18,  # Status
    16,  # Written by
    18,  # Last tested
    16,  # Last tested by
    18,  # Used in workspaces
    18,  # Last changed
    80,  # SQL
    13,  # Tested? (Y/N)
    14,  # Tested on
    16,  # Tested by
    40,  # Notes
)

# What a rule's standing is called, in the words the console uses for it.
# "configured" is a word out of the database and means nothing to a reader.
STANDING: Mapping[RuleStatus, str] = {
    RuleStatus.draft: "Draft",
    RuleStatus.configured: "Awaiting approval",
    RuleStatus.approved: "Approved",
}

#: How wide a rule reaches, said as a sentence rather than as a scope name.
#: The three catalog columns are empty above whatever level the rule sits
#: at, so this is the column that says the emptiness is deliberate.
LEVEL: Mapping[RuleScope, str] = {
    RuleScope.component: "This component",
    RuleScope.business_object: "Every component of the business object",
    RuleScope.module: "Every component in the module",
    RuleScope.anywhere: "Every component (generic)",
    RuleScope.common: "Built in — generated per component",
}


@dataclass(frozen=True)
class Placed:
    """One rule, with the catalog names it is filed under.

    Taken from the catalog by the router, because this module knows nothing
    about how to walk it - and the names are what the sheet is sorted by, so
    they have to be the same strings the console shows.
    """

    rule: Rule
    module: str
    business_object: str
    component: str
    usage: int = 0


def _when(moment: datetime | None) -> str:
    """A date somebody reads, in the sheet's own column rather than a cell
    Excel has to be told how to format. The day, not the second: nobody
    tracking four hundred checks cares which minute one was tested in."""
    return moment.date().isoformat() if moment else ""


def _binds(rule: Rule) -> str:
    """What the rule compares against, as `{Name} = VALUE` on a line each.

    These are the part of a rule that changes from customer to customer, so
    they are the part a reviewer reads first and the part a tester has to
    know to judge an outcome.
    """
    return "\n".join(
        f"{{{bind.name}}} = {bind.value or '(empty)'}" for bind in bind_vars.of(rule.binds)
    )


def _row(placed: Placed) -> list[object]:
    rule = placed.rule
    return [
        placed.module,
        placed.business_object,
        placed.component,
        LEVEL.get(rule.scope, str(rule.scope)),
        rule.id,
        rule.name,
        rule.description,
        "Error" if rule.severity is RuleSeverity.error else "Warning",
        # What the severity actually does to the load, which `include_in_dat`
        # can overrule either way - so it is answered rather than implied.
        "No" if rule.include_in_dat else ("Yes" if rule.severity is RuleSeverity.error else "No"),
        rule.reason,
        _binds(rule),
        STANDING.get(rule.status, str(rule.status)),
        rule.author_name,
        _when(rule.tested_at),
        rule.tested_by,
        placed.usage,
        _when(rule.updated_at),
        # A built-in rule's SQL is written per component as it runs, so there
        # is no one query to put here. Said, rather than left blank beside a
        # row that otherwise looks complete.
        "(generated per component)" if rule.scope is RuleScope.common else rule.sql,
        "",
        "",
        "",
        "",
    ]


def build(placed: Iterable[Placed], *, taken_at: datetime, taken_by: str) -> bytes:
    """The sheet, ready to open: headers frozen, filters on, columns sized.

    In the order it is handed over. The router sorts by the catalog - module,
    then business object, then component, then name - because that is the
    order somebody works through a tracker in, and a sheet arriving in id
    order would be sorted by hand before anybody used it.
    """
    rows = list(placed)
    book = Workbook(write_only=True)
    sheet = book.create_sheet(title=SHEET)
    for index, width in enumerate(WIDTHS, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    # Headers on row 1 and nothing above them, so `AutoFilter` and a frozen
    # pane both land where a reader expects. A title row would push every
    # filter down one and break "sort by column".
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(HEADERS))}{max(len(rows) + 1, 2)}"
    sheet.append(workbook.row(sheet, HEADERS))
    for item in rows:
        sheet.append(workbook.row(sheet, _row(item)))
    if not rows:
        # An empty library is still a file: a sheet of headers says "nothing
        # is filed under this" where a download that never arrived says the
        # export is broken.
        sheet.append(workbook.row(sheet, ["No rules matched. Widen the filters and export again."]))
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def filename(count: int, when: datetime) -> str:
    """`charlie-rules-312-2026-12-17.xlsx`: how many, and the day it was taken.

    The same shape as the JSON bundle's name (`rule_bundle.filename`), so two
    exports of the same library sort beside each other in a downloads folder.
    """
    return f"charlie-rules-{count}-{when.date().isoformat()}.xlsx"


def ordered(placed: Sequence[Placed]) -> list[Placed]:
    """The catalog's own order: module, business object, component, name.

    Generic rules - the ones filed under nothing - sort to the top, because
    they apply to everything below them and reading a tracker from the top
    down should meet them first.
    """
    return sorted(
        placed,
        key=lambda p: (
            p.module.lower(),
            p.business_object.lower(),
            p.component.lower(),
            p.rule.name.lower(),
        ),
    )
