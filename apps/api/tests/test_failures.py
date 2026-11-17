"""The records a validation flagged, as the workbook that goes back.

What matters is that it holds every flagged record and not the fifty a run
keeps for the screen, that the record is the one the customer sent, that the
reason is beside it, and that a whole business object comes back laid out in
the tabs it arrived in.
"""

import io
from collections.abc import Callable
from typing import Any

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent
from tests.conftest import Api, Ctx, upload, xlsx
from tests.test_rule_verdicts import MARKED, check_of, library_rule

PERSON_HEADERS = [
    "PersonNumber",
    "LastName",
    "FirstName",
    "EffectiveStartDate",
    "LegislationCode",
    "NameType",
]

# Three records, two of which the rule below flags.
ROWS: list[list[Any]] = [
    PERSON_HEADERS,
    ["100023", "Whitfield", "Marta", "2024-01-15", "GB", "GLOBAL"],
    ["100024", "Ndiaye", "Ibrahim", "2024-02-01", "US", "GLOBAL"],
    MARKED,  # also US
]


def transformed(api: Api, ctx: Ctx, rows: list[list[Any]]) -> None:
    book = xlsx({"PersonName": rows})
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(api, path, book, "worker.xlsx").status_code == 201
    assert api.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200


def sheets(data: bytes) -> dict[str, list[list[Any]]]:
    book = load_workbook(io.BytesIO(data))
    return {
        name: [list(row) for row in book[name].iter_rows(values_only=True)]
        for name in book.sheetnames
    }


def column(tab: list[list[Any]], name: str) -> int:
    """A column by its heading: the sheet is in staged order, not the order
    the customer's own spreadsheet happened to use."""
    return tab[0].index(name)


def cell(tab: list[list[Any]], row: list[Any], name: str) -> Any:
    return row[column(tab, name)]


BARE = ["Nothing was flagged for this component."]


def flagged_run(login: Callable[[str], Api], ctx: Ctx, **settings: Any) -> int:
    """A rule that flags the two US records, run over three transformed ones."""
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, severity="warning", **settings)
    transformed(analyst, ctx, ROWS)
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(run, rule_id)["findings"] == 2
    return rule_id


def test_a_components_failed_records_come_back_with_the_reason(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    flagged_run(login, ctx, reason="{LegislationCode} is not a legislation we load")
    analyst = login("user")

    got = analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures")
    assert got.status_code == 200
    assert "PersonName_failed_records.xlsx" in got.headers["content-disposition"]
    tab = sheets(got.content)["PersonName"]

    # The record's own columns first - the attributes, as the staging table
    # holds them - and what the console has to say about it appended.
    assert "PersonNumber" in tab[0] and "LegislationCode" in tab[0]
    assert tab[0][-4:] == ["Line", "Validation type", "Error reason", "Warning reason"]
    assert len(tab) == 3  # the header and the two flagged records

    first = tab[1]
    assert cell(tab, first, "PersonNumber") == "100024"
    assert cell(tab, first, "LegislationCode") == "US"
    assert cell(tab, first, "Line") == 3  # line 2 of the .dat is the first record
    assert cell(tab, first, "Validation type") == "Warning"
    # A warning rule: the warning column carries it and the error column is
    # empty, which is how the file says the record will still load.
    # The rule names itself in front of its reason: there is no column of
    # rule names to read across to.
    assert (
        cell(tab, first, "Warning reason") == "Legislation is US - US is not a legislation we load"
    )
    assert not cell(tab, first, "Error reason")


def test_every_flagged_record_is_there_not_the_sample(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The run keeps fifty rows for the screen. The workbook is the whole set,
    which is the difference between a report and a preview."""
    admin, analyst = login("admin"), login("user")
    many: list[list[Any]] = [PERSON_HEADERS]
    for n in range(60):
        many.append([f"2000{n:02d}", "Okafor", "Chidi", "2024-03-01", "US", "GLOBAL"])
    rule_id = library_rule(admin, ctx, severity="warning")
    transformed(analyst, ctx, many)
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["findings"] == 60
    assert len(check["sample"]) < 60  # capped for the screen

    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)
    assert len(tab["PersonName"]) == 61  # the header and all sixty


def test_a_record_failing_two_rules_is_on_one_line(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The sheet is the customer's data with the verdict appended, so a record
    appears once and carries everything wrong with it."""
    admin = login("admin")
    flagged_run(login, ctx, reason="{LegislationCode} is not a legislation we load")
    second = library_rule(
        admin,
        ctx,
        name="Name type is GLOBAL",
        sql=('SELECT line_number, "NameType"\nFROM "PersonName"\nWHERE "NameType" = \'GLOBAL\''),
        severity="warning",
        reason="Name type {NameType} needs review",
    )
    admin.send("POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [second]})
    analyst = login("user")
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")

    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)[
        "PersonName"
    ]
    rows = [r for r in tab[1:] if cell(tab, r, "PersonNumber") == "100024"]
    assert len(rows) == 1
    both = rows[0]
    # Both are warnings, so both reasons are in the one column, joined - and
    # each names its own rule, which is what tells them apart.
    said = cell(tab, both, "Warning reason")
    assert "Legislation is US - US is not a legislation we load" in said
    assert "Name type is GLOBAL - Name type GLOBAL needs review" in said


def test_an_error_among_warnings_is_what_the_line_says(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A record that collected both says both: the error is what stops it
    loading, and the warning beside it was not dropped."""
    admin = login("admin")
    flagged_run(login, ctx, reason="{LegislationCode} is not loaded")
    stopper = library_rule(
        admin,
        ctx,
        name="Name type must not be GLOBAL",
        sql='SELECT line_number\nFROM "PersonName"\nWHERE "NameType" = \'GLOBAL\'',
        reason="Name type must not be GLOBAL",
    )
    admin.send("POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [stopper]})
    analyst = login("user")
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")

    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)[
        "PersonName"
    ]
    flagged = [r for r in tab[1:] if cell(tab, r, "PersonNumber") == "100024"]
    assert len(flagged) == 1
    assert cell(tab, flagged[0], "Validation type") == "Error and warning"
    # One record, two verdicts, two columns: neither hides the other.
    assert (
        cell(tab, flagged[0], "Error reason")
        == "Name type must not be GLOBAL - Name type must not be GLOBAL"
    )
    assert cell(tab, flagged[0], "Warning reason") == "Legislation is US - US is not loaded"


def test_the_whole_business_object_comes_back_in_its_tabs(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The same tabs as the Customer Data workbook it came from, including the
    components that flagged nothing - a missing tab reads as a component that
    was never run."""
    flagged_run(login, ctx, reason="{LegislationCode} is not loaded")
    analyst = login("user")

    got = analyst.client.get(f"{ctx.base}/business-objects/{ctx.worker['id']}/failures")
    assert got.status_code == 200
    assert "Worker_failed_records.xlsx" in got.headers["content-disposition"]
    book = sheets(got.content)

    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    assert "PersonName" in book
    assert len(book["PersonName"]) == 3
    # Every other component of the object is a tab too, and says why it is bare.
    others = [name for name in book if name != "PersonName"]
    assert others
    for name in others:
        assert book[name] == [BARE]


def test_a_component_left_out_of_the_load_has_no_tab(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A business object can leave a component out of this load. An empty tab
    would read as a component that was checked and found clean."""
    flagged_run(login, ctx, reason="{LegislationCode} is not loaded")
    analyst = login("user")
    # Every component of Worker this workspace loads except PersonName, which
    # is the one with flagged records.
    staged = {c["componentId"] for c in analyst.get(f"{ctx.base}/journey").json()["components"]}
    others = [
        c["id"] for c in ctx.worker["components"] if c["id"] in staged and c["id"] != ctx.person
    ]
    put = analyst.send(
        "PUT",
        f"{ctx.base}/business-objects/{ctx.worker['id']}/components",
        {"componentIds": others},
    )
    assert put.status_code == 200, put.text

    book = sheets(
        analyst.client.get(f"{ctx.base}/business-objects/{ctx.worker['id']}/failures").content
    )
    assert "PersonName" not in book


def test_a_component_that_was_never_validated_says_so(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    transformed(analyst, ctx, ROWS)
    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)
    assert tab["PersonName"] == [BARE]


def test_an_outsider_cannot_take_the_records(login: Callable[[str], Api], ctx: Ctx) -> None:
    """They are customer data: the same door as everything else in the
    workspace."""
    outsider = login("Priya")
    assert outsider.client.get(f"{ctx.base}/components/{ctx.person}/failures").status_code == 404
    assert (
        outsider.client.get(f"{ctx.base}/business-objects/{ctx.worker['id']}/failures").status_code
        == 404
    )


# The columns of a customer's own making, carried in the reserved slots. A
# rule reads one by its slot - `flex1` is what its SQL names and what the
# editor offers it - so a reason that names the slot has to render the value
# that is in it, in the workbook as well as on the screen.
FLEX_HEADERS = [*PERSON_HEADERS, "Cost Centre"]
FLEX_ROWS: list[list[Any]] = [
    FLEX_HEADERS,
    ["100023", "Whitfield", "Marta", "2024-01-15", "GB", "GLOBAL", "FINANCE-01"],
    [*MARKED, "PAYROLL-07"],
]

FLAG_US_WITH_FLEX = (
    'SELECT line_number, "PersonNumber", flex1\nFROM "PersonName"\nWHERE "LegislationCode" = \'US\''
)


def test_a_reason_naming_a_flexfield_slot_renders_what_is_in_it(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The workbook reads the record by its attribute names, and the slot is
    not one of them: `flex1` is the column, "Cost Centre" is what the customer
    calls it. The schema the reasons are rendered against has to be this
    workspace's own - the one that knows which slot holds what - or the value
    renders as `?` and the sheet that goes back says nothing.
    """
    admin, analyst = login("admin"), login("user")
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": FLEX_ROWS}),
        "worker.xlsx",
    )
    mapped = admin.send(
        "PUT",
        f"{ctx.base}/components/{ctx.person}/flexfields",
        {"columns": [{"column": "Cost Centre", "slot": "flex1"}]},
    )
    assert mapped.status_code == 200, mapped.text
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    rule_id = library_rule(
        admin,
        ctx,
        sql=FLAG_US_WITH_FLEX,
        severity="warning",
        reason="Cost centre {flex1} is not one we load",
    )
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(run, rule_id)["findings"] == 1

    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)[
        "PersonName"
    ]
    said = cell(tab, tab[1], "Warning reason")
    assert "PAYROLL-07" in said, said
    assert "?" not in said, said


def test_each_reason_is_on_a_line_of_its_own(login: Callable[[str], Api], ctx: Ctx) -> None:
    """A record that failed three rules has three sentences in the cell, and
    they are read one under the other.

    Two things make that true and neither does on its own: the reasons are
    joined with a newline, and the cell is set to wrap - Excel keeps a
    newline in an unwrapped cell and draws the lot as one long line running
    out under the columns beside it.
    """
    admin = login("admin")
    flagged_run(login, ctx, reason="{LegislationCode} is not a legislation we load")
    # The column is quoted: PostgreSQL folds an unquoted NameType to lower
    # case and there is no such column, which is exactly what the SQL check
    # warns about when a rule is written that way.
    for name, field in (("Name type is GLOBAL", "NameType"), ("Has a last name", "LastName")):
        second = library_rule(
            admin,
            ctx,
            name=name,
            sql=f'SELECT line_number, "{field}"\nFROM "PersonName"\nWHERE "NameType" = \'GLOBAL\'',
            severity="warning",
            reason=f"{name}: {{{field}}}",
        )
        admin.send("POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [second]})
    analyst = login("user")
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")

    data = analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content
    tab = sheets(data)["PersonName"]
    row = next(r for r in tab[1:] if cell(tab, r, "PersonNumber") == "100024")
    said = cell(tab, row, "Warning reason")
    assert len(said.splitlines()) == 3, said
    assert said.splitlines()[0].startswith("Legislation is US - ")
    assert "; " not in said, "run together on one line"

    # And the cell says to wrap, or the lines are there and not shown.
    book = load_workbook(io.BytesIO(data))["PersonName"]
    at = column(tab, "Warning reason") + 1
    written = book.cell(row=tab.index(row) + 1, column=at)
    assert written.alignment.wrap_text is True
    assert written.alignment.vertical == "top"
    # The record's own columns top out with it, so a row four lines deep
    # reads against the first of them rather than the last.
    assert book.cell(row=tab.index(row) + 1, column=1).alignment.vertical == "top"
    # And the reason columns are wide enough to read a sentence in.
    assert book.column_dimensions[get_column_letter(at)].width >= 40
