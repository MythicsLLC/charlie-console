"""A value is checked against the lookup its attribute is bound to.

The pod says which attribute takes which lookup and what that lookup permits
(`charlie.services.pod_attributes`). A value the pod never listed is not an
HDL error - the file loads and the record is rejected in Oracle, which is the
slowest way anyone could find out - so it is checked here, and the reason it
gives names the column and the value that is wrong.

It is a rule in the library (a0047) and it runs because it is attached (a0054),
like the rules people write. Validate used to make it of its own accord as
well, which meant the row in the library described something happening
elsewhere: nobody could read it in the Rules step, set it to warn, or turn it
off. So every component in a workspace is given it instead - by the seed,
by the API as a component joins, and by a0054 for the ones that joined
before - and what gets flagged is what always got flagged.
"""

from collections.abc import Callable
from typing import Any

from sqlalchemy.orm import Session, sessionmaker

from tests.conftest import Api, Ctx
from tests.test_core import rule_named
from tests.test_failures import PERSON_HEADERS, cell, sheets, transformed
from tests.test_pod_attributes_api import seed_pod

# Two records the pod's legislation lookup permits, and one it does not.
ROWS: list[list[Any]] = [
    PERSON_HEADERS,
    ["100023", "Whitfield", "Marta", "2024-01-15", "GB", "GLOBAL"],
    ["100024", "Ndiaye", "Ibrahim", "2024-02-01", "US", "GLOBAL"],
    ["100025", "Okafor", "Chidi", "2024-03-01", "ZZ", "GLOBAL"],
]

PERMITTED = [
    {"attribute_name": "LegislationCode", "code_name": "HCM_LEGISLATION", "value": value}
    for value in ("US", "GB")
]


def checks_named(run: dict[str, Any], name: str) -> list[dict[str, Any]]:
    return [c for c in run["results"] if c["name"] == name]


def validate(login: Callable[[str], Api], ctx: Ctx, rows: list[list[Any]]) -> dict[str, Any]:
    analyst = login("user")
    transformed(analyst, ctx, rows)
    return analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()


def test_a_value_the_pods_lookup_does_not_permit_is_flagged(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(maker, ctx.workspace["podId"], lookups=PERMITTED)

    run = validate(login, ctx, ROWS)

    checks = checks_named(run, "Lookup Validation")
    assert len(checks) == 1  # one attribute of this component is bound to a lookup
    found = checks[0]
    assert found["status"] == "Failed"
    assert found["findings"] == 1  # ZZ only; US and GB are permitted
    assert "LegislationCode" in found["message"]
    # A value Oracle would reject is a record the file is better off without
    # (a0029), so the check fails, the record is left out, and the other two
    # load: the run passes and the component is validated.
    assert found["excluded"] == 1
    assert run["status"] == "Passed" and run["excluded"] == 1


def test_the_reason_names_the_column_and_the_value(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """What goes back to the customer is the record and a sentence saying
    which cell is wrong and what is in it."""
    seed_pod(maker, ctx.workspace["podId"], lookups=PERMITTED)
    validate(login, ctx, ROWS)

    analyst = login("user")
    got = analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures")
    assert got.status_code == 200
    tab = sheets(got.content)["PersonName"]

    flagged = [r for r in tab[1:] if cell(tab, r, "PersonNumber") == "100025"]
    assert len(flagged) == 1
    assert (
        cell(tab, flagged[0], "Error reason")
        == "Lookup Validation - (Invalid lookup value for LegislationCode) - ZZ"
    )


def test_a_pod_that_has_loaded_no_lookups_checks_nothing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """An empty permitted set would call every value wrong on the strength of
    a report nobody has run, so no check is made.

    The rule is attached all the same, so the run says so rather than saying
    nothing: a check that is quietly absent and one that had nothing to do
    look identical in a report, and only one of them is reassuring.
    """
    run = validate(login, ctx, ROWS)
    checks = checks_named(run, "Lookup Validation")
    assert len(checks) == 1
    assert checks[0]["status"] == "Skipped" and checks[0]["findings"] == 0


def test_a_blank_is_left_to_the_required_check(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """ "Not filled in" and "not a permitted value" are different things to
    say, and saying both about one empty cell helps nobody."""
    seed_pod(maker, ctx.workspace["podId"], lookups=PERMITTED)
    rows: list[list[Any]] = [
        PERSON_HEADERS,
        ["100023", "Whitfield", "Marta", "2024-01-15", "", "GLOBAL"],
    ]

    run = validate(login, ctx, rows)

    checks = checks_named(run, "Lookup Validation")
    assert len(checks) == 1
    assert checks[0]["findings"] == 0


def test_required_values_name_the_attribute_that_is_blank(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The built-in required check is a check per required attribute, so its
    reason can say which one the record left empty."""
    rows: list[list[Any]] = [
        PERSON_HEADERS,
        ["100023", "", "Marta", "2024-01-15", "GB", "GLOBAL"],
    ]

    run = validate(login, ctx, rows)

    flagged = [c for c in checks_named(run, "Required Values") if c["findings"]]
    assert len(flagged) == 1
    assert "LastName" in flagged[0]["message"]

    analyst = login("user")
    tab = sheets(analyst.client.get(f"{ctx.base}/components/{ctx.person}/failures").content)[
        "PersonName"
    ]
    assert (
        cell(tab, tab[1], "Error reason")
        == "Required Values - ('LastName' is required and cannot be empty) - (blank)"
    )


# ------------------------------------------- the rule behind the check
#
# The check is a built-in kind, and the library holds a rule for it like it
# holds one for Required Values: something to read, to see the reach of, and
# to attach where a workspace wants it named among its own rules. Attaching
# it must not change what the check does - Validate reports an attached kind
# under the library rule's name instead of making it itself.


def test_the_library_holds_the_lookup_check_as_a_built_in(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")

    rule = rule_named(admin, "Lookup Validation")

    assert rule["scope"] == "common" and rule["kind"] == "lookup_values"
    # Approved, because it is the check the console already makes; and an
    # error that rejects its records, which is what it already does with a
    # value the pod does not permit.
    assert rule["status"] == "approved"
    assert rule["severity"] == "error" and rule["includeInDat"] is False
    # Built in: generated per component, so there is nothing of it to delete.
    gone = admin.send("DELETE", f"/api/rules?ids={rule['id']}").json()
    assert [s["reason"] for s in gone["skipped"]] == ["It is built in and cannot be deleted."]


def test_every_component_in_a_workspace_is_given_it(login: Callable[[str], Api], ctx: Ctx) -> None:
    """What makes it the same check it was when Validate ran it of its own
    accord: it is on, everywhere it used to run, without anybody attaching
    it.

    On every component and not only those whose attributes take a lookup
    today, because that is a fact about pod data that may not be loaded yet -
    a gate here would withhold the rule from a component that takes a lookup
    next week. Where there is nothing of its kind to check it makes no
    checks, which is exactly what the built-in did.
    """
    admin = login("admin")
    rule = rule_named(admin, "Lookup Validation")

    on = admin.get(f"{ctx.base}/components/{ctx.person}/rules").json()
    assert [r for r in on if r["ruleId"] == rule["id"] and r["active"]]

    # Work Relationship binds nothing to a lookup, and has it too: what it
    # checks is settled when it runs, not when it is handed out.
    elsewhere = admin.get(f"{ctx.base}/components/{ctx.relationship}/rules").json()
    assert [r for r in elsewhere if r["ruleId"] == rule["id"]]

    # And so it is not among the rules there are left to add.
    offered = admin.get(f"{ctx.base}/components/{ctx.person}/rules/available").json()
    assert rule["id"] not in offered


def test_the_check_is_reported_under_the_rule_that_made_it(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """Once, and traceable: the run names the library rule it came from, so
    the check in front of somebody can be opened, read and re-rated."""
    seed_pod(maker, ctx.workspace["podId"], lookups=PERMITTED)
    admin = login("admin")
    rule = rule_named(admin, "Lookup Validation")

    run = validate(login, ctx, ROWS)

    checks = checks_named(run, "Lookup Validation")
    assert len(checks) == 1  # not one from the library and one from the run
    found = checks[0]
    assert found["ruleId"] == rule["id"]
    assert found["findings"] == 1 and found["excluded"] == 1
    assert run["status"] == "Passed" and run["excluded"] == 1


def test_detaching_it_stops_the_check(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The point of moving it into the library: a workspace with a reason to
    not make this check can now say so, which it could not while Validate
    made it regardless."""
    seed_pod(maker, ctx.workspace["podId"], lookups=PERMITTED)
    admin = login("admin")
    rule = rule_named(admin, "Lookup Validation")
    gone = admin.send("DELETE", f"{ctx.base}/components/{ctx.person}/rules/{rule['id']}")
    assert gone.status_code in (200, 204), gone.text

    run = validate(login, ctx, ROWS)

    assert checks_named(run, "Lookup Validation") == []
    # And the record it would have flagged now loads, which is the whole of
    # what detaching it means.
    assert run["status"] == "Passed" and run["excluded"] == 0
