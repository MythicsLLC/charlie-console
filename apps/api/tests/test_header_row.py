"""Finding the row that holds the attribute names (a0026).

A customer data template opens with a title, a description and a row of
hints, so the exact attribute names are on row 4. An extract someone pasted
together has them on row 1. Both are uploaded, so neither position can be
assumed: the row is found by looking for the names the component has.
"""

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from charlie.models import CustomerWorkbook
from charlie.models.customer_data import customer_data_rows
from charlie.services import customer_data, workbook
from tests.conftest import Api, Ctx, upload, xlsx

# What an Oracle HCM template looks like above its data: the business object,
# what it is for, which columns are required, and only then the names.
TEMPLATE: list[list[Any]] = [
    ["Worker", None, None],
    ["Person names for the Worker business object", None, None],
    ["Required", "Required", "Optional"],
    ["PersonNumber", "LastName", "FirstName"],
    ["300008", "Okafor", "Chidi"],
    ["300009", "Ndiaye", "Ibrahim"],
]


def sheets(rows: list[list[Any]]) -> bytes:
    return xlsx({"PersonName": rows})


def attributes(app_db: Session, component_id: int) -> set[str]:
    return customer_data.attribute_names(app_db, component_id)


def test_the_names_are_found_on_row_four_of_a_template(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    api = login("user")
    posted = upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", sheets(TEMPLATE), "w.xlsx"
    )
    assert posted.status_code == 201, posted.text

    book = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    tab = next(s for s in book.sheets if s["name"] == "PersonName")
    # The names, not the title and not the hints.
    assert tab["columns"] == ["PersonNumber", "LastName", "FirstName"]
    # And the two records under them, not the three rows above them.
    assert tab["rows"] == 2


def test_the_rows_above_the_names_are_not_data(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The title and the hints are decoration; landing them as records is how
    a load arrives at the pod with 'Required' in a last name."""
    api = login("user")
    upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", sheets(TEMPLATE), "w.xlsx"
    )
    while customer_data.land_one(maker):
        pass
    landed = app_db.scalars(
        select(customer_data_rows.c.attribute1).where(
            customer_data_rows.c.component_id == ctx.person
        )
    ).all()
    assert len(landed) == 2
    assert "Required" not in landed


def test_an_extract_with_the_names_on_row_one_still_loads(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The shape every workbook had before this, which has to keep working."""
    rows: list[list[Any]] = [["PersonNumber", "LastName"], ["300008", "Okafor"]]
    api = login("user")
    posted = upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", sheets(rows), "w.xlsx"
    )
    assert posted.status_code == 201, posted.text
    book = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    tab = next(s for s in book.sheets if s["name"] == "PersonName")
    assert tab["columns"] == ["PersonNumber", "LastName"] and tab["rows"] == 1


def test_a_sheet_whose_names_are_nowhere_is_refused_with_what_it_found(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Landing it would fill the banks with columns no attribute can claim,
    and the analyst would find out at the transform, or not at all."""
    rows: list[list[Any]] = [["Title of the sheet"], ["Nickname"], ["Bob"]]
    posted = upload(
        login("user"),
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        sheets(rows),
        "w.xlsx",
    )
    assert posted.status_code == 400
    detail = posted.json()["detail"]
    assert "attribute names" in detail
    assert "Title of the sheet" in detail  # what it did find, so it can be fixed


def test_a_sheet_belonging_to_no_component_keeps_its_top_row(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """An instructions tab is not a component and is not held to one: there
    are no attribute names it could be failing to hold."""
    book = xlsx(
        {
            "PersonName": [["PersonNumber"], ["300008"]],
            "Instructions": [["How to fill this in"], ["Start at row 4"]],
        }
    )
    posted = upload(
        login("user"), f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", book, "w.xlsx"
    )
    assert posted.status_code == 201, posted.text
    stored = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    tab = next(s for s in stored.sheets if s["name"] == "Instructions")
    assert tab["columns"] == ["How to fill this in"]


@pytest.mark.parametrize(
    ("rows", "expected"),
    [
        # The names win over a row above them that happens to be filled.
        ([["x", "y"], ["PersonNumber", "LastName"], ["1", "a"]], 1),
        # Blank rows above the names are passed over.
        ([[None, None], [None, None], ["PersonNumber", "LastName"], ["1", "a"]], 2),
        # Where two rows match, the first of them is the header.
        ([["PersonNumber", "LastName"], ["PersonNumber", "LastName"], ["1", "a"]], 0),
    ],
)
def test_where_the_header_lands(rows: list[list[Any]], expected: int) -> None:
    wanted = {workbook.normalize(n) for n in ("PersonNumber", "LastName")}
    data = workbook.read_sheet(xlsx({"PersonName": rows}), "PersonName", wanted)
    assert data.headers[:2] == ["PersonNumber", "LastName"]
    # Everything under the header row is a record, and nothing above it is.
    assert len(data.rows) == len(rows) - expected - 1
