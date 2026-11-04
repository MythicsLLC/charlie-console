"""How wide a rule reaches: one component, a business object, a module, or
anything (a0025, a0033).

A rule written for more than one component cannot name one component's table,
so it reads `staging` and the run puts the component being validated there.
Which components it then reaches is not something the rule declares - it is
offered to the ones whose columns it names - so what these check is that the
offer, the run and the refusals all agree about that.
"""

from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent, Rule, RuleScope
from charlie.services import rule_schema
from tests.conftest import Api, Ctx, upload, xlsx
from tests.test_rule_verdicts import ROWS, check_of, transformed

# Written over the portable name, so it fits any component that loads a
# legislation code - which under Worker is more than one of them.
PORTABLE_SQL = (
    'SELECT line_number, "LegislationCode"\nFROM staging\nWHERE "LegislationCode" = \'US\''
)
# Something only PersonName has, so a rule naming it reaches no further.
NARROW_SQL = 'SELECT line_number, "LastName"\nFROM staging\nWHERE "LastName" IS NULL'
# A column components under both of Core HR's business objects load, which is
# what a module rule is for: Worker's and Organization's alike.
MODULE_SQL = (
    'SELECT line_number, "EffectiveStartDate"\nFROM staging\nWHERE "EffectiveStartDate" IS NULL'
)


def module_of(api: Api, name: str) -> dict[str, Any]:
    return next(m for m in api.get("/api/catalog").json() if m["name"] == name)


def make(api: Api, body: dict[str, Any]) -> Any:
    return api.send("POST", "/api/rules", {"description": "", **body})


def approved(api: Api, body: dict[str, Any]) -> int:
    created = make(api, body)
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    assert api.send("POST", f"/api/rules/{rule_id}/test").json()["ok"]
    assert api.send("POST", f"/api/rules/{rule_id}/approve", {"note": ""}).status_code == 200
    return rule_id


def available(api: Api, ctx: Ctx, component_id: int) -> list[int]:
    path = f"{ctx.base}/components/{component_id}/rules/available"
    return api.get(path).json()


# ------------------------------------------------------------- writing one
def test_a_business_object_rule_is_written_against_the_portable_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    rule_id = approved(
        admin,
        {
            "name": "No US legislation under Worker",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": PORTABLE_SQL,
        },
    )
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["scope"] == "business_object"
    assert out["businessObjectId"] == worker.business_object_id
    # It belongs to no component, which is the whole point of it.
    assert out["componentId"] is None


def test_the_schema_a_wider_rule_is_written_against_says_what_shares_a_column(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    schema = admin.get(
        f"/api/rules/schema?scope=business_object&businessObjectId={worker.business_object_id}"
    ).json()

    # One table, under the name every component answers to.
    assert schema["stagingTable"] == rule_schema.PORTABLE
    names = [t["name"] for t in schema["tables"]]
    assert rule_schema.PORTABLE in names
    assert "PersonName" not in names
    # And each column says how much of the reach loads it, because a column
    # two of five components have is a different proposition from one they
    # all do.
    staged = next(t for t in schema["tables"] if t["name"] == rule_schema.PORTABLE)
    assert any("components" in c["note"] for c in staged["columns"])
    assert "PersonNumber" in schema["attributes"]


def test_a_rule_that_fits_nothing_in_reach_is_refused(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """It would only ever be an error in somebody's run."""
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    refused = make(
        admin,
        {
            "name": "Names a column nothing has",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": "SELECT line_number, nonesuch FROM staging WHERE nonesuch IS NULL",
        },
    )
    assert refused.status_code == 400
    assert "would never run" in refused.json()["detail"]


def test_a_module_rule_is_written_against_every_component_under_the_module(
    login: Callable[[str], Api],
) -> None:
    """Between one business object and the whole catalog. What Core HR checks
    is not what Payroll checks, and the business objects under a module share
    a vocabulary the catalog does not."""
    admin = login("admin")
    core_hr = module_of(admin, "Core HR")
    rule_id = approved(
        admin,
        {
            "name": "Core HR needs an effective start date",
            "scope": "module",
            "moduleId": core_hr["id"],
            "sql": MODULE_SQL,
        },
    )
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["scope"] == "module" and out["moduleId"] == core_hr["id"]
    # It belongs to no one component and to no one business object.
    assert out["componentId"] is None and out["businessObjectId"] is None

    # The reach crosses the business objects, which is the whole point of it.
    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {"scope": "module", "moduleId": core_hr["id"], "sql": MODULE_SQL},
    ).json()
    assert verdict["ok"]
    assert verdict["reach"] == sum(len(bo["components"]) for bo in core_hr["businessObjects"])
    under = {bo["name"]: {c["name"] for c in bo["components"]} for bo in core_hr["businessObjects"]}
    fits = set(verdict["fits"])
    assert fits & under["Worker"] and fits & under["Organization"]

    # And stops at the module: Payroll is somebody else's.
    payroll = module_of(admin, "Payroll")
    elsewhere = admin.send(
        "POST",
        "/api/rules/verify",
        {"scope": "module", "moduleId": payroll["id"], "sql": MODULE_SQL},
    ).json()
    assert set(elsewhere["fits"]) & fits == set()


def test_a_module_rule_is_written_against_the_portable_table(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core_hr = module_of(admin, "Core HR")
    schema = admin.get(f"/api/rules/schema?scope=module&moduleId={core_hr['id']}").json()
    assert schema["stagingTable"] == rule_schema.PORTABLE
    assert schema["moduleId"] == core_hr["id"]
    staged = next(t for t in schema["tables"] if t["name"] == rule_schema.PORTABLE)
    columns = {c["name"] for c in staged["columns"]}
    # Columns from both of its business objects: Worker's and Organization's.
    assert {"LastName", "ClassificationCode"} <= columns


def test_a_module_rule_is_offered_to_the_components_it_fits(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    core_hr = module_of(admin, "Core HR")
    rule_id = approved(
        admin,
        {
            "name": "Effective start date across Core HR",
            "scope": "module",
            "moduleId": core_hr["id"],
            "sql": MODULE_SQL,
        },
    )
    assert rule_id in available(admin, ctx, ctx.person)
    # Work Relationship dates from StartDate, not EffectiveStartDate, so the
    # rule is withheld there rather than offered and left to error.
    assert rule_id not in available(admin, ctx, ctx.relationship)


def test_a_module_rule_that_fits_nothing_in_the_module_is_refused(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    talent = module_of(admin, "Talent")
    refused = make(
        admin,
        {
            "name": "Last name in Talent",
            "scope": "module",
            "moduleId": talent["id"],
            "sql": NARROW_SQL,
        },
    )
    assert refused.status_code == 400, refused.text
    assert "any component in Talent" in refused.json()["detail"]


def test_a_rule_can_be_moved_to_a_module_and_away_again(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """Moving between levels leaves only the id the new level uses: a rule
    that kept the business object it used to reach by would read as being in
    two places at once."""
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    core_hr = module_of(admin, "Core HR")
    rule_id = approved(
        admin,
        {
            "name": "Effective start date",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": MODULE_SQL,
        },
    )
    moved = admin.send(
        "PATCH", f"/api/rules/{rule_id}", {"scope": "module", "moduleId": core_hr["id"]}
    ).json()
    assert (moved["scope"], moved["moduleId"]) == ("module", core_hr["id"])
    assert moved["businessObjectId"] is None and moved["status"] == "draft"

    back = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"scope": "business_object", "businessObjectId": worker.business_object_id},
    ).json()
    assert back["scope"] == "business_object" and back["moduleId"] is None


def test_a_rule_has_to_say_what_it_is_written_for(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    for scope, missing in (
        ("component", "componentId"),
        ("business_object", "businessObjectId"),
        ("module", "moduleId"),
    ):
        refused = make(admin, {"name": "Unanchored", "scope": scope, "sql": PORTABLE_SQL})
        assert refused.status_code == 422, refused.text
        assert missing in refused.text
    # Global says nothing, because there is nothing to say.
    assert (
        make(admin, {"name": "Global one", "scope": "global", "sql": PORTABLE_SQL}).status_code
        == 201
    )


def test_a_rule_can_be_moved_to_another_reach(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A rule can be filed against the wrong thing as easily as it can be
    written wrong. Moving it is as material as changing the SQL - the same
    query reads other rows - so it goes back to draft."""
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    rule_id = approved(admin, {"name": "US legislation", "scope": "global", "sql": PORTABLE_SQL})

    moved = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"scope": "business_object", "businessObjectId": worker.business_object_id},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["scope"] == "business_object"
    assert moved.json()["businessObjectId"] == worker.business_object_id
    assert moved.json()["status"] == "draft"

    # And down to the one component, where the SQL has to fit that component
    # alone - this one names a column PersonName has, so it does.
    narrowed = admin.send(
        "PATCH", f"/api/rules/{rule_id}", {"scope": "component", "componentId": ctx.person}
    )
    assert narrowed.status_code == 200, narrowed.text
    assert (narrowed.json()["scope"], narrowed.json()["componentId"]) == ("component", ctx.person)
    assert narrowed.json()["businessObjectId"] is None


def test_a_rule_moved_where_it_would_never_run_is_refused(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The SQL is verified against the reach it is being moved to, because
    that is the only moment anyone can be told. A business object none of
    whose components load the column is a rule that would never run."""
    admin = login("admin")
    person = app_db.get(CatalogComponent, ctx.person)
    assert person is not None
    elsewhere = next(
        c
        for c in app_db.scalars(select(CatalogComponent)).all()
        if c.business_object_id != person.business_object_id
    )
    created = make(admin, {"name": "Last name needed", "scope": "global", "sql": NARROW_SQL})
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    refused = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"scope": "business_object", "businessObjectId": elsewhere.business_object_id},
    )
    assert refused.status_code == 400, refused.text
    assert "would never run" in refused.json()["detail"]
    # Still where it was: a refused move changes nothing.
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["scope"] == "global" and out["businessObjectId"] is None


def test_a_move_has_to_say_what_it_is_moving_to(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    rule_id = approved(admin, {"name": "Global one", "scope": "global", "sql": PORTABLE_SQL})
    refused = admin.send("PATCH", f"/api/rules/{rule_id}", {"scope": "component"})
    assert refused.status_code == 422
    assert "componentId" in refused.text


def test_the_editor_is_told_how_much_of_the_reach_a_rule_fits(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The thing that decides whether a wider rule is worth saving, and the
    one thing nothing else can tell the author."""
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    body = {"scope": "business_object", "businessObjectId": worker.business_object_id}

    wide = admin.send("POST", "/api/rules/verify", {**body, "sql": PORTABLE_SQL}).json()
    narrow = admin.send("POST", "/api/rules/verify", {**body, "sql": NARROW_SQL}).json()
    assert wide["ok"] and narrow["ok"]
    assert wide["reach"] == narrow["reach"] > 1  # the business object's components
    # A column several of them load against one that only PersonName does.
    assert len(wide["fits"]) > len(narrow["fits"])
    assert narrow["fits"] == ["PersonName"]

    # A component rule fits what it was written for, by construction, so it
    # is asked nothing and answers nothing.
    one = admin.send(
        "POST",
        "/api/rules/verify",
        {"componentId": ctx.person, "sql": 'SELECT line_number FROM "PersonName"'},
    ).json()
    assert one["ok"] and one["reach"] == 0 and one["fits"] == []


# ------------------------------------------------------------- offering it
def test_a_business_object_rule_is_offered_to_the_components_it_fits(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    wide = approved(
        admin,
        {
            "name": "Legislation under Worker",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": PORTABLE_SQL,
        },
    )
    narrow = approved(
        admin,
        {
            "name": "First name under Worker",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": NARROW_SQL,
        },
    )

    # PersonName loads both columns, so both are on offer there.
    assert {wide, narrow} <= set(available(admin, ctx, ctx.person))
    # The Assignment component has no first name, so the rule that names one
    # is withheld rather than offered and left to error.
    on_assignment = set(available(admin, ctx, ctx.assignment))
    assert narrow not in on_assignment


def test_a_global_rule_is_offered_wherever_its_columns_are(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    # The bookkeeping columns are on every staging table there is, so a rule
    # that names only those reaches everything.
    anywhere = approved(
        admin,
        {
            "name": "Nothing unreadable",
            "scope": "global",
            "sql": "SELECT line_number\nFROM staging\nWHERE unreadable <> '{}'",
        },
    )
    for component in (ctx.person, ctx.assignment, ctx.relationship):
        assert anywhere in available(admin, ctx, component), component


def test_a_component_rule_is_still_offered_only_to_its_own(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    mine = approved(
        admin,
        {
            "name": "PersonName only",
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "PersonName" WHERE "LegislationCode" = \'US\'',
        },
    )
    assert mine in available(admin, ctx, ctx.person)
    assert mine not in available(admin, ctx, ctx.assignment)


# ------------------------------------------------------------- running it
def test_a_wider_rule_runs_against_the_component_being_validated(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The portable name resolves to this component's own rows, so the SQL
    that was approved is the SQL that runs - nothing is rewritten."""
    admin, analyst = login("admin"), login("user")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    rule_id = approved(
        admin,
        {
            "name": "Legislation is US",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": PORTABLE_SQL,
            "severity": "warning",
            "reason": "This record is loaded as {LegislationCode}",
        },
    )
    attached = admin.send(
        "POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [rule_id]}
    )
    assert attached.status_code == 201, attached.text
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["status"] == "Warning" and check["findings"] == 1
    # The rows it read were PersonName's: the one record loaded as US.
    assert check["sample"][0][1] == "US"
    assert run["status"] == "Passed"

    # The SQL kept in the run is the SQL the library holds, word for word.
    rule = app_db.get(Rule, rule_id)
    assert rule is not None and rule.scope is RuleScope.business_object
    assert check["sql"] == rule.sql == PORTABLE_SQL


def test_the_portable_name_does_not_read_as_pod_reference_data(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """`staging` is not a ref_* table, and a run that took it for one would
    skip every wider rule as waiting for data the pod has not loaded."""
    admin, analyst = login("admin"), login("user")
    worker = app_db.get(CatalogComponent, ctx.person)
    assert worker is not None
    rule_id = approved(
        admin,
        {
            "name": "Legislation under Worker",
            "scope": "business_object",
            "businessObjectId": worker.business_object_id,
            "sql": PORTABLE_SQL,
            "severity": "warning",
        },
    )
    admin.send("POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [rule_id]})
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(run, rule_id)["status"] != "Skipped"
    verdict = rule_schema.verify(PORTABLE_SQL, rule_schema.build("PersonName", "Core HR", []))
    assert verdict.references == []


# ------------------------------------------------- the tables, by their names
def test_a_wider_rule_is_shown_a_table_per_component_it_reaches(
    login: Callable[[str], Api],
) -> None:
    """`staging` is one name over the columns a reach shares, which is what
    the SQL names and not what an author asks for when they ask which tables
    are here. So the tables themselves come back, one per component."""
    admin = login("admin")
    worker = next(
        bo
        for module in admin.get("/api/catalog").json()
        for bo in module["businessObjects"]
        if bo["name"] == "Worker"
    )
    schema = admin.get(
        f"/api/rules/schema?scope=business_object&businessObjectId={worker['id']}"
    ).json()

    # What the SQL may name is unchanged: the portable table.
    assert schema["stagingTable"] == rule_schema.PORTABLE
    # And beside it, the table each component in reach really has.
    names = [t["name"] for t in schema["componentTables"]]
    assert names == [c["name"].replace(" ", "_") for c in worker["components"]]
    assert "PersonName" in names and "Assignment" in names
    by_name = {t["name"]: t for t in schema["componentTables"]}
    assert by_name["PersonName"]["sqlName"] == '"PersonName"'
    assert by_name["PersonName"]["componentId"] == next(
        c["id"] for c in worker["components"] if c["name"] == "PersonName"
    )
    # Each carries its own columns, not the reach's between them.
    assert "LastName" in {c["name"] for c in by_name["PersonName"]["columns"]}
    assert "LastName" not in {c["name"] for c in by_name["Assignment"]["columns"]}


def test_one_component_is_shown_its_own_table(login: Callable[[str], Api], ctx: Ctx) -> None:
    schema = login("admin").get(f"/api/rules/schema?componentId={ctx.person}").json()
    assert [t["name"] for t in schema["componentTables"]] == ["PersonName"]
    assert schema["componentTables"][0]["componentId"] == ctx.person
    assert schema["moreTables"] == 0


def test_the_slots_are_named_by_the_workspace_that_filled_them(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """`flex1` means nothing by itself: which attribute landed in it is the
    workspace's own answer, so Show tables asks for one."""
    admin, analyst = login("admin"), login("user")
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["PersonNumber", "Cost Centre"], ["100", "FIN-01"]]}),
        "w.xlsx",
    )
    saved = admin.send(
        "PUT",
        f"{ctx.base}/components/{ctx.person}/flexfields",
        {"columns": [{"column": "Cost Centre", "slot": "flex1"}]},
    )
    assert saved.status_code == 200, saved.text

    # Without a workspace the slot is a reserved column and nothing more.
    bare = admin.get(f"/api/rules/schema?componentId={ctx.person}").json()
    flex = next(c for c in bare["componentTables"][0]["columns"] if c["name"] == "flex1")
    assert flex["attribute"] == ""

    # With one, it says what this customer put in it.
    named = admin.get(
        f"/api/rules/schema?componentId={ctx.person}&workspaceId={ctx.workspace['id']}"
    ).json()
    assert named["workspaceId"] == ctx.workspace["id"]
    filled = next(c for c in named["componentTables"][0]["columns"] if c["name"] == "flex1")
    assert filled["attribute"] == "Cost Centre" and filled["kind"] == "flex"
    # The slots nothing landed in stay as they are.
    spare = next(c for c in named["componentTables"][0]["columns"] if c["name"] == "flex2")
    assert spare["attribute"] == ""


def test_a_workspace_this_account_is_not_in_names_nothing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    outsider = login("john.doe")
    refused = outsider.client.get(
        f"/api/rules/schema?componentId={ctx.person}&workspaceId={ctx.workspace['id']}"
    )
    assert refused.status_code == 404
