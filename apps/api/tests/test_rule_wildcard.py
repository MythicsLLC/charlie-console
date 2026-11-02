"""`{component}` in a rule's SQL: the table holding the rows being validated.

A table name is the one thing in a rule its author did not choose, and
writing it out ties the query to one component. The wildcard unties it: the
author says "the component's table" and the schema says which one, so the
same query can be refiled, widened, and read the same at every level.

What these check is that the one substitution happens everywhere a rule is
read - saving it, testing it, trying it against a workspace's rows and
running it - and that the library still holds what was written while the run
records what it executed.
"""

from collections.abc import Callable
from typing import Any

from charlie.models import CatalogComponent, RuleScope
from charlie.services import reasons, rule_schema
from tests.conftest import Api, Ctx
from tests.test_rule_verdicts import ROWS, check_of, library_rule, transformed
from tests.test_runs import person_schema

# The rule of test_rule_verdicts, written without naming a table.
WILDCARD_SQL = (
    "SELECT line_number, person_number, legislation_code\n"
    "FROM {component}\nWHERE legislation_code = 'US'"
)
# Something every component under Worker loads, so a wider rule written with
# the wildcard has somewhere to go.
SHARED_SQL = "SELECT line_number, person_number\nFROM {component}\nWHERE person_number IS NULL"


# ------------------------------------------------------------ the substitution
def test_the_wildcard_becomes_the_table_the_rows_are_in() -> None:
    schema = person_schema()
    assert (
        rule_schema.expand("SELECT line_number FROM {component}", schema)
        == "SELECT line_number FROM stg_person_name"
    )
    # However it was typed, and wherever it appears.
    many = rule_schema.expand(
        "SELECT a.line_number FROM {component} a JOIN { Component } b "
        "ON b.person_number = a.person_number",
        schema,
    )
    assert many.count("stg_person_name") == 2 and "{" not in many
    # A no-op on SQL that names the table, and on SQL already expanded, so a
    # caller need not know which of the two it is holding.
    plain = "SELECT line_number FROM stg_person_name"
    assert rule_schema.expand(plain, schema) == plain
    assert rule_schema.expand(rule_schema.expand(WILDCARD_SQL, schema), schema) == (
        rule_schema.expand(WILDCARD_SQL, schema)
    )


def test_a_wider_rule_gets_the_portable_name() -> None:
    """There is no one component to name at that level, and the wildcard
    stands for the rows being validated either way."""
    schema = rule_schema.build_portable("any component of Worker", "Core HR", [])
    assert "FROM staging" in rule_schema.expand(SHARED_SQL, schema)


def test_the_wildcard_is_verified_against_the_table_it_stands_for() -> None:
    schema = person_schema()
    verdict = rule_schema.verify(WILDCARD_SQL, schema)
    # What it reads is the real table, so everything downstream - the reach,
    # the reference data a run must load first - reads the same as if the
    # author had typed the name.
    assert verdict.ok and verdict.tables == ["stg_person_name"]
    # And a mistake is reported in the words of the table, not of the word
    # the author typed.
    typo = rule_schema.verify("SELECT line_number FROM {component} WHERE lastname = ''", schema)
    assert "lastname is not a column of stg_person_name" in typo.warnings[0]


def test_what_a_wildcard_rule_returns_can_still_be_read() -> None:
    """Without the schema the SQL does not parse, and "no opinion" would
    stand in for an answer the caller needs: it decides what a reason may
    fill in, and whether a rule can name the records it rejects."""
    assert rule_schema.output_names(WILDCARD_SQL) is None
    assert rule_schema.output_names(WILDCARD_SQL, person_schema()) == {
        "line_number",
        "person_number",
        "legislation_code",
    }


def test_a_reason_may_name_the_table_the_way_the_sql_did() -> None:
    table = person_schema().staging
    assert reasons.unknown("{component.person_number} is wrong", table) == []
    assert (
        reasons.render("{component.person_number}", ["person_number"], ["100025"], table)
        == "100025"
    )
    # Some other table is still refused: the rule will never have it in hand.
    assert reasons.unknown("{ref_lookup.meaning}", table) == ["ref_lookup.meaning"]


def test_the_formatter_lays_the_query_out_and_keeps_the_wildcard(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Format is the editor's button, and it goes through the same parser the
    checker uses: what comes back is the query as the checker reads it, with
    the wildcard carried through rather than filled in."""
    admin = login("admin")
    laid = admin.send(
        "POST",
        "/api/rules/format",
        {"sql": "select line_number, person_number from {component} where person_number is null"},
    )
    assert laid.status_code == 200, laid.text
    sql = laid.json()["sql"]
    assert sql.startswith("SELECT")
    assert "{component}" in sql and "stg_" not in sql
    assert sql.count("\n") >= 2  # a clause to a line, not one long one
    # And what it gives back is still a rule: it verifies where the original
    # did, which is the whole point of formatting with the parser.
    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {"sql": sql, "scope": "component", "componentId": ctx.person},
    ).json()
    assert verdict["ok"] and verdict["tables"] == ["stg_person_name"]


def test_sql_the_parser_cannot_read_is_not_rearranged(login: Callable[[str], Api]) -> None:
    """A formatter that guessed would hand back something nobody wrote."""
    refused = login("admin").send("POST", "/api/rules/format", {"sql": "SELECT FROM WHERE ("})
    assert refused.status_code == 400
    assert "does not parse" in refused.json()["detail"]


# ------------------------------------------------------------------- the run
def test_a_rule_written_with_the_wildcard_runs_against_the_component(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, sql=WILDCARD_SQL, reason="{component.person_number} is US")
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["status"] == "Failed" and check["findings"] == 1
    # It named the record, so the record stays out of the .dat: the wildcard
    # is a table name and nothing else about the rule changed.
    assert check["excluded"] == 1 and run["status"] == "Passed"
    assert check["reasons"] == ["100025 is US"]
    # The run records what it executed, with the name filled in; the library
    # holds what was written, so the rule can still be refiled.
    assert "stg_person_name" in check["sql"] and "{component}" not in check["sql"]
    stored = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert "{component}" in stored["sql"]


def test_a_wildcard_rule_can_be_refiled_without_rewriting_its_sql(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The point of the wildcard. The same query, moved to the component next
    door, verifies against that component's table instead."""
    admin = login("admin")
    created = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Person number is required",
            "description": "",
            "componentId": ctx.person,
            "sql": SHARED_SQL,
        },
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    moved = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"scope": "component", "componentId": ctx.assignment},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["componentId"] == ctx.assignment
    # Moving it is as material as changing it, so it is a draft again - and
    # it tests clean against Assignment's own table, untouched.
    assert moved.json()["status"] == "draft"
    assert admin.send("POST", f"/api/rules/{rule_id}/test").json()["ok"]


def test_a_wider_rule_written_with_the_wildcard_reaches_what_it_names(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """`staging` is what a wider rule reads; the wildcard is the same table
    under the name the author wrote, so which components it fits is decided
    the same way."""
    admin = login("admin")
    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {
            "sql": SHARED_SQL,
            "scope": "business_object",
            "businessObjectId": ctx.worker["id"],
        },
    ).json()
    assert verdict["ok"]
    # Every component under Worker that loads a person number, and no others.
    assert "PersonName" in verdict["fits"] and "Assignment" in verdict["fits"]
    assert verdict["reach"] >= len(verdict["fits"])
    assert sorted(verdict["outputs"]) == ["line_number", "person_number"]


def test_a_wildcard_rule_is_tried_against_a_workspaces_own_rows(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The trial runs it where a run would, so what it flags there is what it
    would flag in the run - wildcard and all."""
    admin, analyst = login("admin"), login("user")
    transformed(analyst, ctx, ROWS)
    trial = admin.send(
        "POST",
        "/api/rules/trial",
        {
            "sql": WILDCARD_SQL,
            "scope": "component",
            "componentId": ctx.person,
            "workspaceId": ctx.workspace["id"],
        },
    ).json()
    assert trial["ok"] and trial["flagged"] == 1
    assert trial["tables"] == ["stg_person_name"]


def test_a_wildcard_rule_that_names_a_column_the_component_lacks_is_still_refused(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The wildcard says which table, not what is in it: a rule for the whole
    catalog still has to name something its components load."""
    admin = login("admin")
    refused: Any = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Nothing loads this",
            "description": "",
            "scope": "global",
            "sql": "SELECT line_number, nonesuch FROM {component} WHERE nonesuch IS NULL",
        },
    )
    assert refused.status_code == 400
    assert "No column this rule names" in refused.json()["detail"]


def test_an_unknown_table_is_still_an_unknown_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Any
) -> None:
    """The wildcard is one name, not a licence to read anything."""
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None and component.id == ctx.person
    refused = login("admin").send(
        "POST",
        "/api/rules",
        {
            "name": "Reads the console's own tables",
            "description": "",
            "scope": RuleScope.component.value,
            "componentId": ctx.person,
            "sql": "SELECT line_number FROM {component} JOIN users ON true",
        },
    )
    assert refused.status_code == 400
    assert "Table users does not exist" in refused.json()["detail"]
