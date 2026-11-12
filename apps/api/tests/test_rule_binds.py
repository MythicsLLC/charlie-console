"""Bind variables: the values a rule compares against, named in its SQL.

A rule that looks for `'HIRE'` has one customer's word written into its
logic, and the next customer's word is different. The console's old answer
was a pod's **miscellaneous setup** - one dialog per pod, for four fixed
events, nowhere near the rule that needed it - and anything else was still a
copy of the rule per customer. A bind variable is the answer that scales: the
value gets a name, the name goes in the SQL, and the logic is written once.

What these check is the one claim the whole thing rests on. **A value is a
value.** It is filled in as a SQL literal everywhere the query is read -
saved, checked, laid out, tested, run - so changing one is never changing the
rule: an approved rule stays approved, one workspace can say what its own
customer calls the thing, and nothing a caller types can reach the query as
SQL.
"""

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy.orm import Session, sessionmaker

from charlie.models import RuleStatus, WorkspaceRule
from charlie.services import binds, sql_check
from tests.conftest import Api, Ctx
from tests.test_rule_verdicts import ROWS, check_of, library_rule, transformed


def ran_with(run: dict[str, Any], rule_id: int) -> str:
    """The SQL this run read for the rule: its bind variables filled in, and
    so what it actually compared against."""
    return str(check_of(run, rule_id)["sql"])


# The rule of test_rule_verdicts, with the legislation it flags named rather
# than written in. Configured with `US`, it flags the one marked record; told
# `GB`, it flags the other two - so what the value did is visible in a count.
FLAG_SQL = (
    'SELECT line_number, "PersonNumber", "LegislationCode"\n'
    'FROM "PersonName"\nWHERE "LegislationCode" IN ({Flagged})'
)
FLAGGED = {
    "name": "Flagged",
    "description": "The legislations this customer loads nothing under",
    "kind": "list",
    "value": "US",
}


def rule_with_binds(admin: Api, ctx: Ctx, **settings: Any) -> int:
    """The flagging rule, with its one variable, tested, approved, attached."""
    return library_rule(admin, ctx, FLAG_SQL, binds=[FLAGGED], **settings)


# ----------------------------------------------------------- what a value becomes
def test_a_value_becomes_a_literal_and_never_sql() -> None:
    """The whole safety of this: text is quoted and its quotes doubled, a
    number goes in bare, and a list becomes the quoted items an `IN (...)` is
    written around."""
    assert binds.literal("text", "HIRE") == "'HIRE'"
    assert binds.literal("number", "16") == "16"
    assert binds.literal("list", "HIRE, REHIRE") == "'HIRE', 'REHIRE'"
    # Whatever is typed is one value, including the thing that would end it.
    assert binds.literal("text", "O'BRIEN") == "'O''BRIEN'"
    assert binds.literal("text", "x' OR 1=1 --") == "'x'' OR 1=1 --'"
    # A list splits on the commas first, so this is two values and each of
    # them is still one value.
    assert binds.literal("list", "a','b") == "'a''', '''b'"
    # An empty list matches nothing, which is what "this customer has none of
    # those" means, and is still valid SQL.
    assert binds.literal("list", "  ") == "NULL"
    assert binds.literal("text", "") == "''"


def test_a_number_has_to_be_one() -> None:
    assert binds.number("-3.5") == "-3.5" and binds.number(" 42 ") == "42"
    for wrong in ("", "NaN", "Infinity", "1_000", "16; DROP TABLE x", "16 OR 1=1"):
        with pytest.raises(binds.Wrong):
            binds.number(wrong)


def test_expanding_fills_in_what_it_knows_and_leaves_the_rest() -> None:
    declared = [binds.Bind("Flagged", "", "list", "US, CA")]
    filled = binds.expand(FLAG_SQL, declared)
    assert "IN ('US', 'CA')" in filled and "{" not in filled
    # However it was typed, and wherever it appears.
    assert binds.expand("{ flagged } {FLAGGED}", declared) == "'US', 'CA' 'US', 'CA'"
    # The wildcard is a table, not a value, so this does not touch it - and a
    # brace naming nothing at all is left for the SQL checker to report, which
    # is the only reader that can say where it is.
    left = binds.expand("FROM {component} WHERE a IN ({Typo})", declared)
    assert left == "FROM {component} WHERE a IN ({Typo})"


def test_a_declaration_is_checked_before_it_is_stored() -> None:
    held = binds.clean([FLAGGED, {"name": "MinAge", "kind": "number", "value": "16"}])
    assert [b.name for b in held] == ["Flagged", "MinAge"]
    for wrong in (
        {"name": ""},  # a variable needs a name
        {"name": "2Bad"},  # and one SQL could hold
        {"name": "component"},  # which the wildcard has taken
        {"name": "Age", "kind": "date"},  # a kind it knows how to fill in
        {"name": "Age", "kind": "number", "value": "sixteen"},  # a readable value
    ):
        with pytest.raises(binds.Wrong):
            binds.clean([wrong])
    with pytest.raises(binds.Wrong, match="two bind variables"):
        binds.clean([{"name": "Flagged"}, {"name": "flagged"}])
    with pytest.raises(binds.Wrong, match="at most"):
        binds.clean([{"name": f"B{n}"} for n in range(binds.MAX_BINDS + 1)])


def test_laying_the_query_out_keeps_the_braces() -> None:
    """Braces are not SQL, so formatting means standing something parseable
    in for them and putting them back - the library stores what was
    written."""
    declared = [binds.Bind("Flagged", "", "list", "US")]
    stood_in, marks = binds.stand_in(FLAG_SQL, declared)
    assert "{" not in stood_in and marks
    assert binds.put_back(stood_in, marks) == FLAG_SQL
    # The wildcard is left to the formatter's own stand-in, and a brace
    # nothing declares is left alone.
    kept, _ = binds.stand_in("FROM {component} WHERE a = {Typo}", declared)
    assert kept == "FROM {component} WHERE a = {Typo}"


# ------------------------------------------------------------- in the library
def test_a_rule_is_saved_with_its_variables_and_checked_with_their_values(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    created = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Legislation is flagged",
            "componentId": ctx.person,
            "sql": FLAG_SQL,
            "binds": [FLAGGED],
        },
    )
    assert created.status_code == 201, created.text
    rule = created.json()
    assert rule["binds"] == [FLAGGED]
    # The library holds what was written, braces and all: the value is filled
    # in when the query is read, not when it is stored.
    assert "{Flagged}" in rule["sql"]

    # Checked with the values filled in, so the editor's verdict is about the
    # query that will run rather than about a parse error over a brace.
    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {"componentId": ctx.person, "sql": FLAG_SQL, "binds": [FLAGGED]},
    ).json()
    assert verdict["ok"] and verdict["tables"] == ["PersonName"]
    # And laid out with the braces still in it.
    laid = admin.send("POST", "/api/rules/format", {"sql": FLAG_SQL, "binds": [FLAGGED]}).json()[
        "sql"
    ]
    assert "{Flagged}" in laid and "US" not in laid


def test_a_brace_the_rule_has_no_variable_for_is_refused_by_name(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Said in the author's words - the name, and the names there are -
    rather than as the line and column where PostgreSQL gave up on a `{`."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Misspelt",
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "PersonName" WHERE "LegislationCode" IN ({Flaged})',
            "binds": [FLAGGED],
        },
    )
    assert refused.status_code == 400
    assert "{Flaged}" in refused.text and "Flagged" in refused.text


def test_a_bad_declaration_is_refused_by_name(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Two of a name",
            "componentId": ctx.person,
            "sql": FLAG_SQL,
            "binds": [FLAGGED, {**FLAGGED, "value": "GB"}],
        },
    )
    assert refused.status_code == 400 and "Flagged" in refused.text


def test_changing_a_value_leaves_an_approved_rule_approved(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The point of the whole mechanism. What was approved is the logic, and
    a value is a parameter of it: the rule does not go back to draft, and the
    stamp saying when it last passed stands."""
    admin = login("admin")
    rule_id = rule_with_binds(admin, ctx)
    approved = admin.get("/api/rules").json()[-1]
    assert approved["status"] == "approved" and approved["testedAt"]

    saved = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"binds": [{**FLAGGED, "value": "GB, CA"}]},
    )
    assert saved.status_code == 200, saved.text
    after = saved.json()
    assert after["binds"][0]["value"] == "GB, CA"
    assert after["status"] == "approved"
    assert after["testedAt"] == approved["testedAt"]

    # Changing the SQL is a different matter, and still is.
    moved = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"sql": 'SELECT line_number FROM "PersonName" WHERE "LastName" IS NULL'},
    )
    assert moved.status_code == 200 and moved.json()["status"] == RuleStatus.draft.value


def test_taking_a_variable_off_a_rule_is_refused_while_the_sql_names_it(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The binds are checked against whichever SQL is in force, so an
    approved rule cannot be left with a brace nothing fills in."""
    admin = login("admin")
    rule_id = rule_with_binds(admin, ctx)
    refused = admin.send("PATCH", f"/api/rules/{rule_id}", {"binds": []})
    assert refused.status_code == 400 and "{Flagged}" in refused.text


# -------------------------------------------------------------- for one test
def test_a_test_can_be_run_with_another_customers_words(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A value sent with a test is used for that run of the query and
    forgotten: the rule is tried against other words, not edited into a rule
    about them."""
    admin, analyst = login("admin"), login("user")
    rule_id = rule_with_binds(admin, ctx)
    transformed(analyst, ctx, ROWS)
    where = {"workspaceId": ctx.workspace["id"], "componentId": ctx.person}

    configured = admin.send("POST", f"/api/rules/{rule_id}/test", where).json()
    assert configured["ok"] and configured["flagged"] == 1, "the one US record"

    other = admin.send("POST", f"/api/rules/{rule_id}/test", {**where, "binds": {"Flagged": "GB"}})
    assert other.json()["flagged"] == 2, "the two GB records"
    # And nothing was kept: the rule still compares against what it was
    # configured with.
    assert admin.get("/api/rules").json()[-1]["binds"][0]["value"] == "US"

    # A name this rule has not got is refused rather than ignored, because a
    # value quietly dropped is a test that proved something else.
    refused = admin.send("POST", f"/api/rules/{rule_id}/test", {**where, "binds": {"Flaged": "GB"}})
    assert refused.status_code == 400 and "Flaged" in refused.text


def test_sql_that_is_not_a_rule_yet_is_tried_with_its_declarations(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The create dialog has no rule to read the variables off, so it sends
    the declarations with the trial."""
    admin, analyst = login("admin"), login("user")
    transformed(analyst, ctx, ROWS)
    tried = admin.send(
        "POST",
        "/api/rules/trial",
        {
            "componentId": ctx.person,
            "sql": FLAG_SQL,
            "declared": [FLAGGED],
            "workspaceId": ctx.workspace["id"],
            "binds": {"Flagged": "GB"},
        },
    ).json()
    assert tried["ok"] and tried["flagged"] == 2


# ---------------------------------------- configured in the library, and there only
def test_every_workspace_reads_the_value_the_library_configured(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Where the mechanism earns its keep, and where it stops: one rule, one
    value, maintained where the check itself is written and approved.

    Changing it is not editing the rule - the approved SQL is untouched and
    the rule does not go back to draft - and the next validation reads the
    new value, in every workspace the rule runs in.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = rule_with_binds(admin, ctx)
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(run, rule_id)["findings"] == 1, "the configured value"
    # The SQL written down against the result is what ran, value and all:
    # nothing downstream has to know a brace was ever in it.
    assert "IN ('US')" in ran_with(run, rule_id)

    said = admin.send("PATCH", f"/api/rules/{rule_id}", {"binds": [{**FLAGGED, "value": "GB"}]})
    assert said.status_code == 200, said.text
    assert said.json()["status"] == "approved", "a value is not the logic"

    again = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(again, rule_id)["findings"] == 2, "the value the library now holds"
    assert "IN ('GB')" in ran_with(again, rule_id)


def test_a_workspace_cannot_say_what_the_rule_compares_against(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """An attachment says whether the check runs here, not what it is about.

    Refused rather than ignored: a console still offering a workspace values
    of its own is told so, instead of reporting a value saved that no
    validation would ever read.
    """
    admin = login("admin")
    rule_id = rule_with_binds(admin, ctx)
    attached = f"{ctx.base}/components/{ctx.person}/rules/{rule_id}"
    here = f"{ctx.base}/components/{ctx.person}/rules"

    refused = admin.send("PATCH", attached, {"bindValues": {"Flagged": "GB"}})
    assert refused.status_code == 422, refused.text
    assert "bindValues" not in admin.get(here).text
    # Turning it off here is still this workspace's own business.
    assert admin.send("PATCH", attached, {"active": False}).status_code == 200
    assert [r for r in admin.get(here).json() if r["ruleId"] == rule_id and not r["active"]]


def test_a_value_stored_against_an_attachment_is_not_read(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The column outlived the feature, and what is in it is a customer's own
    codes - so it is kept rather than dropped. Nothing reads it: a run that
    meets one validates on the library's value, which is the approved one."""
    admin, analyst = login("admin"), login("user")
    rule_id = rule_with_binds(admin, ctx)
    transformed(analyst, ctx, ROWS)
    with maker.begin() as db:
        held = db.get(WorkspaceRule, (ctx.workspace["id"], rule_id, ctx.person))
        assert held is not None
        held.bind_values = {"Flagged": "GB"}

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert run.status_code == 201, run.text
    assert "IN ('US')" in ran_with(run.json(), rule_id)
    assert check_of(run.json(), rule_id)["findings"] == 1


def test_a_value_with_a_quote_in_it_is_a_value(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The claim this all rests on, through the whole stack: whatever a
    consultant types is one value in the query, and the run reads rows rather
    than failing or doing something else."""
    admin, analyst = login("admin"), login("user")
    rule_id = rule_with_binds(admin, ctx)
    transformed(analyst, ctx, ROWS)
    assert (
        admin.send(
            "PATCH",
            f"/api/rules/{rule_id}",
            {"binds": [{**FLAGGED, "value": "GB') OR 1=1 --"}]},
        ).status_code
        == 200
    )
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["status"] == "Passed" and check["findings"] == 0, "no legislation is called that"
    assert "'GB'') OR 1=1 --'" in check["sql"]


# ------------------------------------------ what a kind can be filled in with
def test_a_variable_cannot_be_left_holding_a_value_it_cannot_read(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """One question, asked wherever a value arrives: can this kind be filled
    in with this? A number variable configured with a word is refused at the
    rule, and so is a test run with one."""
    admin = login("admin")
    rule_id = rule_with_binds(admin, ctx)

    refused = admin.send(
        "PATCH", f"/api/rules/{rule_id}", {"binds": [{**FLAGGED, "kind": "number"}]}
    )
    assert refused.status_code == 400 and "Flagged" in refused.text and "US is not" in refused.text

    made = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"binds": [{**FLAGGED, "kind": "number", "value": "16"}]},
    )
    assert made.status_code == 200, made.text
    tried = admin.send(
        "POST",
        f"/api/rules/{rule_id}/test",
        {"workspaceId": ctx.workspace["id"], "binds": {"Flagged": "GB"}},
    )
    assert tried.status_code == 400 and "Flagged: GB is not a number." in tried.text


def test_a_builtin_has_no_sql_to_name_a_variable_in(login: Callable[[str], Api], ctx: Ctx) -> None:
    """A built-in rule's checks are generated per component from that
    component's own shape, and nothing there fills a brace in. A variable
    declared on one would do nothing at all."""
    admin = login("admin")
    built_in = next(r for r in admin.get("/api/rules").json() if r["scope"] == "common")
    refused = admin.send(
        "PATCH",
        f"/api/rules/{built_in['id']}",
        {"binds": [{"name": "Codes", "description": "", "kind": "list", "value": "A, B"}]},
    )
    assert refused.status_code == 409 and "built in" in refused.text
    # Everything else about it is still editable, binds said and all.
    said = admin.send("PATCH", f"/api/rules/{built_in['id']}", {"binds": [], "severity": "warning"})
    assert said.status_code == 200 and said.json()["binds"] == []


def test_what_a_kind_can_read_is_asked_by_filling_it_in() -> None:
    """One question, however it is asked: declared on a rule, or typed for a
    single test of one."""
    assert binds.unreadable("number", "sixteen") == "sixteen is not a number."
    assert binds.unreadable("number", "16") == ""
    assert binds.unreadable("text", "sixteen") == "" and binds.unreadable("list", "a, b") == ""


# ------------------------------------------- a brace that cannot be filled in
def test_a_brace_inside_quotes_is_found_before_the_parser_sees_it() -> None:
    """Quoting a brace is always a mistake, and never one the parser can
    describe: the value arrives quoted, so `'{Flagged}'` becomes `''US''`
    and PostgreSQL gives up somewhere to the right of what was typed."""
    quoted = "SELECT line_number FROM {component} WHERE \"LegislationCode\" = '{Flagged}'"
    assert binds.quoted(quoted) == ["Flagged"]
    # The table's name arrives quoted too, so the wildcard is the same mistake.
    assert binds.quoted('SELECT line_number FROM "{component}"') == ["component"]
    # An escaped quote does not end the text, so this brace is still inside it.
    assert binds.quoted("SELECT a FROM t WHERE b = 'it''s {Flagged}'") == ["Flagged"]
    # Joined on rather than quoted, which is how a value goes inside a
    # pattern - and the pattern's own quotes hold no brace.
    assert binds.quoted("SELECT a FROM t WHERE b LIKE '%' || {Flagged} || '%'") == []
    assert binds.quoted(FLAG_SQL) == []


def test_a_quoted_brace_is_refused_with_what_the_quotes_do(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """By name, with the way to put a value inside a longer piece of text -
    not as a column number in a query the author never wrote."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Quoted brace",
            "componentId": ctx.person,
            "sql": ('SELECT line_number FROM "PersonName" WHERE "LegislationCode" = \'{Flagged}\''),
            "binds": [FLAGGED],
        },
    )
    assert refused.status_code == 400
    detail = refused.json()["detail"]
    assert "{Flagged} is written inside quotes" in detail
    assert "'%' || {Flagged} || '%'" in detail
    # And the editor says so as it is typed, rather than at save.
    checked = admin.send(
        "POST",
        "/api/rules/verify",
        {
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "{component}"',
            "binds": [FLAGGED],
        },
    )
    assert checked.status_code == 400 and "{component}" in checked.json()["detail"]


def test_sql_that_does_not_parse_says_what_was_read_there() -> None:
    """The line and column are into the query as it runs - variables filled
    in, wildcard standing for a table - so the text is quoted back with them.
    Without it the author counts characters in a string nobody is looking
    at, and sqlglot's own answer is a Python class name."""
    verdict = sql_check.check("SELECT line_number FROM \"PersonName\" WHERE \"Code\" = ''US''")
    assert not verdict.ok
    said = verdict.errors[0]
    assert "line 1, column" in said and "reading: " in said
    assert "''US''" in said
    ended = sql_check.check('SELECT line_number FROM "PersonName" WHERE "Code" = \'US\' AND')
    assert not ended.ok and "<class" not in ended.errors[0] and "AND" in ended.errors[0]
