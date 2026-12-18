"""The rule library as a spreadsheet: the tracker somebody tests against.

The JSON bundle is a file for another console. This is the file for a
person - the one whose job is to work through four hundred checks and record
which have been tried - and what it has to get right is different:

- every rule in it, not a ticked handful, because a tracker of some of the
  library tracks nothing;
- the catalog's own names in their own columns, so it sorts and filters into
  "everything on Worker nobody has tried" without a formula;
- empty columns at the end that belong to whoever is testing;
- and nothing in it that Excel would run. The descriptions and reasons are
  free text somebody typed, and a `=cmd|…` leaving here in a file with
  Mythics' name on it would be this console's fault.
"""

import io
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from openpyxl import load_workbook

from charlie.services import rule_sheet
from tests.conftest import Api, Ctx
from tests.test_rule_bundles import rule
from tests.test_rule_reach import PORTABLE_SQL

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def sheet(api: Api, query: str = "") -> Any:
    """The tracker, as rows of cell values."""
    response = api.get(f"/api/rules/export.xlsx{query}")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == XLSX
    book = load_workbook(io.BytesIO(response.content))
    return book[rule_sheet.SHEET]


def rows(api: Api, query: str = "") -> list[list[Any]]:
    return [list(row) for row in sheet(api, query).iter_rows(values_only=True)]


def column(table: list[list[Any]], header: str) -> list[Any]:
    at = table[0].index(header)
    return [row[at] for row in table[1:]]


def test_exports_the_whole_library_without_being_asked_for_ids(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A tracker is of the library. The bundle takes ids because what somebody
    carries to the next project is a handful; this is the thing being tracked,
    so the default is all of it."""
    admin = login("admin")
    rule(admin, ctx, name="Legislation is US")
    rule(admin, ctx, name="Person number required")
    names = column(rows(admin), "Rule name")
    assert "Legislation is US" in names
    assert "Person number required" in names
    # The built-in rules are in it too: they run against components like any
    # other check, and a tracker that left them out would come up short.
    assert len(names) >= 3


def test_takes_the_named_rules_when_some_are_ticked(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    one = rule(admin, ctx, name="Legislation is US")
    rule(admin, ctx, name="Person number required")
    assert column(rows(admin, f"?ids={one['id']}"), "Rule name") == ["Legislation is US"]


def test_refuses_an_id_the_library_does_not_have(login: Callable[[str], Api]) -> None:
    """Rather than quietly handing back a shorter sheet than was asked for."""
    admin = login("admin")
    response = admin.get("/api/rules/export.xlsx?ids=999999")
    assert response.status_code == 404
    assert "999999" in response.text


def test_files_each_rule_under_the_catalog_names_it_is_written_for(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    table = rows(admin, f"?ids={made['id']}")
    row = dict(zip(table[0], table[1], strict=True))
    assert row["Module"]
    assert row["Business object"] == "Worker"
    assert row["Component"] == "PersonName"
    assert row["Applies to"] == "This component"
    assert row["Rule ID"] == made["id"]
    assert row["Status"] == "Draft"
    assert row["Validation type"] == "Error"
    # An error leaves the records it flags out of the .dat unless the rule
    # says to load them anyway.
    assert row["Rejects records"] == "Yes"


def test_says_a_generic_rule_applies_everywhere_rather_than_leaving_it_blank(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A rule written for the whole catalog is filed under nothing, and the
    three catalog columns are empty for it. The column that says so is what
    keeps that from reading as missing data."""
    admin = login("admin")
    made = rule(
        admin,
        ctx,
        name="No trailing whitespace anywhere",
        componentId=None,
        scope="global",
        sql=PORTABLE_SQL,
    )
    row = dict(zip(*rows(admin, f"?ids={made['id']}")[:2], strict=True))
    assert row["Module"] is None
    assert row["Component"] is None
    assert row["Applies to"] == "Every component (generic)"


def test_leaves_the_testers_columns_empty_and_last(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The point of the file: it is filled in down its right-hand edge."""
    admin = login("admin")
    made = rule(admin, ctx)
    table = rows(admin, f"?ids={made['id']}")
    assert table[0][-4:] == ["Tested? (Y/N)", "Tested on", "Tested by", "Notes"]
    assert table[1][-4:] == [None, None, None, None]


def test_opens_ready_to_work_in(login: Callable[[str], Api], ctx: Ctx) -> None:
    """Headers frozen and filters on: a tracker nobody can sort is a list."""
    admin = login("admin")
    rule(admin, ctx)
    out = sheet(admin)
    assert out.freeze_panes == "A2"
    assert out.auto_filter.ref is not None
    assert out.auto_filter.ref.startswith("A1:")


def test_writes_a_typed_formula_as_text(login: Callable[[str], Api], ctx: Ctx) -> None:
    """A description is free text. Excel reads a leading `=` as intent, and
    this file is downloaded and sent to a customer."""
    admin = login("admin")
    made = rule(admin, ctx, description="=cmd|' /C calc'!A0")
    table = rows(admin, f"?ids={made['id']}")
    row = dict(zip(table[0], table[1], strict=True))
    assert row["Description"] == "=cmd|' /C calc'!A0"
    at = table[0].index("Description")
    assert sheet(admin, f"?ids={made['id']}").cell(row=2, column=at + 1).data_type == "s"


def test_exports_a_rule_whose_text_was_pasted_from_somewhere_else(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A control character in one rule used to be a 500 for the whole export.

    Rules are written by pasting: out of a PDF, an email, a Word document, a
    terminal. Any of those can carry a vertical tab or a form feed, which the
    .xlsx format has no place for - openpyxl refuses the cell rather than
    write one, and the refusal came out of the endpoint as "Failed" in the
    browser, for the whole library, with nothing to say which of four hundred
    rules was carrying it.

    The character goes; the rest of the text stays, and the break it stood
    for becomes a space rather than welding the two words together.
    """
    admin = login("admin")
    made = rule(
        admin,
        ctx,
        name="Pasted rule",
        description="Flags records\x0bloaded against the wrong one\x0c",
        reason="Check the\x1blegislation code",
    )
    table = rows(admin, f"?ids={made['id']}")
    row = dict(zip(table[0], table[1], strict=True))
    # The trailing one never reaches here: the field is stripped on the way
    # in, and Python counts a form feed as whitespace. The one in the middle
    # is the one that used to take the export down.
    assert row["Description"] == "Flags records loaded against the wrong one"
    assert row["Reason shown"] == "Check the legislation code"
    # And the whole library still comes down, which is how it is asked for.
    assert admin.get("/api/rules/export.xlsx").status_code == 200


def test_names_the_file_after_what_is_in_it(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    rule(admin, ctx)
    response = admin.get("/api/rules/export.xlsx")
    disposition = response.headers["content-disposition"]
    assert "charlie-rules-" in disposition
    assert disposition.endswith(".xlsx") or ".xlsx" in disposition


def test_records_the_export_in_the_audit_trail(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    rule(admin, ctx)
    assert admin.get("/api/rules/export.xlsx").status_code == 200
    events = admin.get("/api/audit/events?entity=rule").json()
    exports = [e for e in events if e["action"] == "export"]
    assert exports and exports[0]["after"]["format"] == "xlsx"


def test_an_empty_sheet_says_so_rather_than_being_a_file_of_headers() -> None:
    """Not reachable through the endpoint - every library has the built-ins,
    and an id that is not in the library is refused - but a sheet is a file
    somebody opens, and one that arrives empty has to say which of the two
    things that means."""
    book = load_workbook(
        io.BytesIO(rule_sheet.build([], taken_at=datetime.now(UTC), taken_by="admin"))
    )
    rows = [list(r) for r in book[rule_sheet.SHEET].iter_rows(values_only=True)]
    assert rows[0][0] == "Module"
    assert "No rules matched" in str(rows[1][0])
