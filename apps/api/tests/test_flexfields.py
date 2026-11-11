"""Flexfields: the columns a customer's workbook has that the template has not.

The golden template is the HDL shape - its METADATA line is every attribute
HDL will take - so a column outside it has nowhere to go in the file, and
nowhere to go in this workspace's staging table either. An instance's own
descriptive segments arrive exactly that way: the customer fills them in
columns of their own naming, beside the ones the template carries.

That is what the fifteen reserved slots are for. A column somebody wants
carried is put in one, and from there it is an attribute like any other: it
is staged, it goes into the .dat, and a rule can read it.

These check the three things that makes true - the extra columns are found
rather than configured, a mapped one is carried where it was put, and a slot
carries one column.
"""

from collections.abc import Callable
from typing import Any

from sqlalchemy.orm import Session

from charlie.models import CatalogComponent
from charlie.services import registry, staging
from tests.conftest import Api, Ctx, state_of, upload, xlsx

# Two columns the PersonName template does not carry, beside two it does.
EXTRA: list[list[Any]] = [
    ["PersonNumber", "LastName", "Cost Centre", "Joined on"],
    ["100", "Doe", "FINANCE-01", "15/01/2024"],
]


def with_extras(api: Api, ctx: Ctx, rows: list[list[Any]] | None = None) -> None:
    upload(
        api,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": rows or EXTRA}),
        "w.xlsx",
    )


def test_a_flexfield_is_a_column_the_template_does_not_carry(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Found, not configured: the sheet says what it holds, the workspace says
    what it loads, and the difference is the list."""
    admin, analyst = login("admin"), login("user")
    with_extras(analyst, ctx)

    found = admin.get(f"{ctx.base}/components/{ctx.person}/flexfields").json()
    assert found["sheet"] == "PersonName"
    # PersonNumber and LastName are the template's, so they are not in it.
    assert [c["column"] for c in found["columns"]] == ["Cost Centre", "Joined on"]
    assert all(c["slot"] == "" for c in found["columns"])
    # Fifteen slots, none of them carrying anything yet.
    assert len(found["slots"]) == 15
    assert set(found["slots"].values()) == {""}

    # The journey says how many there are, which is what decides whether the
    # Customer Data dialog offers a mapping for the component at all.
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["flexfields"] == 2


def test_a_component_with_no_extra_columns_has_no_flexfields(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin, analyst = login("admin"), login("user")
    with_extras(analyst, ctx, [["PersonNumber", "LastName"], ["100", "Doe"]])

    assert admin.get(f"{ctx.base}/components/{ctx.person}/flexfields").json()["columns"] == []
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["flexfields"] == 0


def test_a_component_with_no_workbook_has_nothing_to_map(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Nothing is known about a sheet nobody has uploaded, and the dialog says
    so rather than offering a mapping against a guess."""
    found = login("admin").get(f"{ctx.base}/components/{ctx.person}/flexfields").json()
    assert (found["sheet"], found["columns"]) == ("", [])


def test_a_mapped_column_is_carried_in_its_slot(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The whole point: a column the template has no place for is loaded
    anyway, in the slot it was put in, read as what it was said to hold."""
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    with_extras(analyst, ctx)

    path = f"{ctx.base}/components/{ctx.person}"
    saved = admin.send(
        "PUT",
        f"{path}/flexfields",
        {
            "columns": [
                {"column": "Cost Centre", "slot": "flex1"},
                {"column": "Joined on", "slot": "flex2", "declaredType": "DATE"},
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert {c["column"]: c["slot"] for c in out["columns"]} == {
        "Cost Centre": "flex1",
        "Joined on": "flex2",
    }
    assert out["slots"]["flex1"] == "Cost Centre"

    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert "Cost Centre" in headers
    assert rows[0][headers.index("Cost Centre")] == "FINANCE-01"
    # Read as a date, because that is what it was said to hold.
    assert rows[0][headers.index("Joined on")] == "2024/01/15"

    row = next(
        r for r in registry.live(app_db, ctx.workspace["id"], ctx.person) if r.name == "Joined on"
    )
    # The slot itself is text whatever this workspace reads out of it: a slot
    # cannot be a date here and a number in the next workspace.
    assert (row.column_name, row.data_type, row.declared_type) == ("flex2", "VARCHAR", "DATE")
    assert row.source == registry.WORKBOOK


def test_a_slot_carries_one_column(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin, analyst = login("admin"), login("user")
    with_extras(analyst, ctx)

    refused = admin.send(
        "PUT",
        f"{ctx.base}/components/{ctx.person}/flexfields",
        {
            "columns": [
                {"column": "Cost Centre", "slot": "flex1"},
                {"column": "Joined on", "slot": "flex1"},
            ]
        },
    )
    assert refused.status_code == 400
    assert "flex1" in refused.json()["detail"]


def test_a_column_the_sheet_does_not_have_is_refused(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The dialog offers what the sheet holds; this is a request going around
    it, or a workbook replaced while it was open."""
    admin, analyst = login("admin"), login("user")
    with_extras(analyst, ctx)

    refused = admin.send(
        "PUT",
        f"{ctx.base}/components/{ctx.person}/flexfields",
        {"columns": [{"column": "Nothing like it", "slot": "flex1"}]},
    )
    assert refused.status_code == 400
    assert "not a column this sheet has" in refused.json()["detail"]


def test_unmapping_a_column_gives_its_slot_back(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin, analyst = login("admin"), login("user")
    with_extras(analyst, ctx)
    path = f"{ctx.base}/components/{ctx.person}/flexfields"
    assert (
        admin.send("PUT", path, {"columns": [{"column": "Cost Centre", "slot": "flex1"}]})
    ).status_code == 200

    out = admin.send("PUT", path, {"columns": [{"column": "Cost Centre", "slot": ""}]})
    assert out.status_code == 200, out.text
    assert out.json()["slots"]["flex1"] == "", "the slot is free for the next column"
    assert [c["slot"] for c in out.json()["columns"]] == ["", ""]
    app_db.expire_all()
    assert not [
        r for r in registry.live(app_db, ctx.workspace["id"], ctx.person) if r.name == "Cost Centre"
    ]


def test_mapping_sends_the_component_back_through_transform(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """What was transformed was built without the column, so it no longer
    stands: the rows stay where they are and stop counting as a transform."""
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    with_extras(analyst, ctx)
    path = f"{ctx.base}/components/{ctx.person}"
    assert analyst.send("POST", f"{path}/transform").status_code == 200

    admin.send(
        "PUT", f"{path}/flexfields", {"columns": [{"column": "Cost Centre", "slot": "flex1"}]}
    )
    app_db.expire_all()
    assert staging.count(app_db, ctx.workspace["id"], component) == 1
    assert staging.completeness(app_db, ctx.workspace["id"], component)
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["transformedAt"] is None


def test_only_an_administrator_maps_them(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    with_extras(analyst, ctx)
    # An analyst sees what there is to map, and cannot map it - the same
    # bargain as the attributes grid beside it.
    assert analyst.get(f"{ctx.base}/components/{ctx.person}/flexfields").status_code == 200
    refused = analyst.send(
        "PUT",
        f"{ctx.base}/components/{ctx.person}/flexfields",
        {"columns": [{"column": "Cost Centre", "slot": "flex1"}]},
    )
    assert refused.status_code == 403


def test_mapping_before_anything_else_does_not_cost_the_template_its_columns(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A workspace takes its copy of the template the first time anything
    asks for the component's attributes, and `registry.adopt` answers "has it
    already?" by whether there are rows.

    A flexfield is a row, and mapping one is allowed before the component has
    been opened or transformed - so one mapped flexfield stood for the whole
    template, the copy was never taken, and the component staged that single
    column and nothing else. The .dat that came out of it held the flexfield
    where the customer's data should have been.
    """
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    with_extras(analyst, ctx)

    # Straight to the mapping: nothing has read this component's attributes.
    path = f"{ctx.base}/components/{ctx.person}"
    mapped = admin.send(
        "PUT", f"{path}/flexfields", {"columns": [{"column": "Cost Centre", "slot": "flex1"}]}
    )
    assert mapped.status_code == 200, mapped.text
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()

    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert "Cost Centre" in headers, "the flexfield is carried"
    # And the template's own columns are still there, which is the regression.
    assert "PersonNumber" in headers and "LastName" in headers
    assert rows[0][headers.index("PersonNumber")] == "100"
    assert rows[0][headers.index("Cost Centre")] == "FINANCE-01"


def test_a_slot_is_read_as_the_type_it_was_given(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The type is the whole reason the dialog asks: the slot is text in
    every workspace, so what the values mean has to be said, and saying it
    changes what reaches the table. A number keeps its thousands separators
    as written and loses them as a number; a flag becomes Y or N."""
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    rows: list[list[Any]] = [
        ["PersonNumber", "LastName", "Headcount", "On payroll"],
        ["100", "Doe", "1,250", "yes"],
    ]
    with_extras(analyst, ctx, rows)
    path = f"{ctx.base}/components/{ctx.person}"
    saved = admin.send(
        "PUT",
        f"{path}/flexfields",
        {
            "columns": [
                {"column": "Headcount", "slot": "flex1", "declaredType": "NUMBER"},
                {"column": "On payroll", "slot": "flex2", "declaredType": "FLAG"},
            ]
        },
    )
    assert saved.status_code == 200, saved.text
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()

    headers, staged = staging.read(app_db, ctx.workspace["id"], component)
    assert staged[0][headers.index("Headcount")] == "1250"
    assert staged[0][headers.index("On payroll")] == "Y"


def test_changing_the_type_sends_the_component_back_through_transform(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The staged values were read as the old type, so they no longer stand -
    the same promise mapping a column into a slot already makes."""
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    with_extras(analyst, ctx, [["PersonNumber", "Joined on"], ["100", "15/01/2024"]])
    path = f"{ctx.base}/components/{ctx.person}"
    admin.send("PUT", f"{path}/flexfields", {"columns": [{"column": "Joined on", "slot": "flex1"}]})
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()
    headers, staged = staging.read(app_db, ctx.workspace["id"], component)
    assert staged[0][headers.index("Joined on")] == "15/01/2024", "as written"

    # Said to be a date: the component is unstamped, and transforming again
    # reads the same text into the one shape a rule can compare.
    admin.send(
        "PUT",
        f"{path}/flexfields",
        {"columns": [{"column": "Joined on", "slot": "flex1", "declaredType": "DATE"}]},
    )
    app_db.expire_all()
    assert state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)["transformedAt"] is None
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()
    headers, staged = staging.read(app_db, ctx.workspace["id"], component)
    assert staged[0][headers.index("Joined on")] == "2024/01/15"
