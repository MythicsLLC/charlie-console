"""Phase 3 API: the rule schema, the sandbox, Validate and Run rules, run
history, the library's Test, and the Claude SQL assistant (with a stand-in
client: tests never call Anthropic)."""

import json
from collections.abc import Callable, Iterator
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import Settings, get_settings
from charlie.models import AiModel, AuditEvent
from charlie.routers.ai import get_key
from charlie.services import assistant, llm, rule_schema, sandbox, sql_check
from charlie.services.rule_schema import AttrShape
from tests.conftest import SEED, Api
from tests.test_journey import PERSON_ROWS, Ctx, state_of, upload, xlsx

LIMITS = sandbox.Limits("charlie-sandbox-local", 5_000, 50)


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


@pytest.fixture
def settings() -> Settings:
    # A small hourly allowance, so the rate limit is reachable in a test.
    return Settings(
        env="test",
        auth_mode="dev",
        cookie_secure=False,
        user_cache_seconds=0,
        ai_requests_per_hour=3,
        anthropic_api_key="",  # never a real key in tests
    )


@pytest.fixture
def ctx(login: Callable[[str], Api]) -> Ctx:
    return Ctx(login("admin"))


def person_schema() -> rule_schema.RuleSchema:
    return rule_schema.build(
        "PersonName",
        "Core HR",
        [
            AttrShape("PersonNumber", "VARCHAR", False, True),
            AttrShape("EffectiveStartDate", "DATE", True, True),
            AttrShape("LastName", "VARCHAR", True, False),
            AttrShape("Salary", "NUMBER", False, False),
        ],
    )


# -------------------------------------------------------------- the schema
def test_schema_is_built_from_the_attributes() -> None:
    schema = person_schema()
    assert schema.staging.name == "PersonName"
    assert [c.name for c in schema.staging.columns] == [
        "line_number",
        "load_id",
        # The map of values that would not convert. It is a real column of the
        # table, so what an author reads names it too.
        "unreadable",
        # The template's own, before the slots: they are what a rule is
        # written about.
        "PersonNumber",
        "EffectiveStartDate",
        "LastName",
        "Salary",
        # The flexfield slots, in every table whether this component fills any
        # of them or not: nothing can name a descriptive flexfield ahead of
        # time, so the columns are reserved rather than derived.
        *[f"flex{n}" for n in range(1, rule_schema.FLEX + 1)],
    ]
    assert {t.name for t in schema.references} >= {"ref_lookup", "ref_legislation", "hcm_worker"}
    assert "ref_element" not in {t.name for t in schema.references}  # Payroll only
    ddl = rule_schema.render_ddl(schema)
    assert 'CREATE TABLE "PersonName" (' in ddl
    assert '"EffectiveStartDate" date' in ddl and "-- user key, required by HDL" in ddl
    assert rule_schema.snake("National Identifier") == "national_identifier"


def test_the_schema_endpoint_says_what_each_column_is() -> None:
    """The editor shows the columns, not CREATE TABLE text, so each one has
    to say which group it belongs to - and the flexfield slot an attribute
    sits in has to name it, or fifteen identical rows say nothing."""
    schema = rule_schema.build(
        "PersonName",
        "Core HR",
        [
            AttrShape("PersonNumber", "VARCHAR", False, True),
            AttrShape("Cost Centre", "VARCHAR", False, False, column="flex1"),
        ],
    )
    staging = next(t for t in rule_schema.shown_tables(schema) if t.name == "PersonName")
    kinds = [rule_schema.column_kind(staging, c) for c in staging.columns]
    # The load's own, then the template's, then the slots: never interleaved.
    assert kinds == ["load"] * 3 + ["template"] + ["flex"] * rule_schema.FLEX
    slot = next(c for c in staging.columns if c.name == "flex1")
    assert slot.attribute == "Cost Centre" and slot.note == "flexfield: Cost Centre"
    # The portable twin is not shown: the same rows under a second name read
    # as a second table to join.
    assert rule_schema.PORTABLE not in {t.name for t in rule_schema.shown_tables(schema)}
    lookup = next(t for t in schema.references if t.name == "ref_lookup")
    assert {rule_schema.column_kind(lookup, c) for c in lookup.columns} == {"data"}


@pytest.mark.parametrize(
    ("sql", "error"),
    [
        ("SELECT * FROM users", "Table users does not exist"),
        ("SELECT * FROM public.runs", "Table public.runs does not exist"),
        ("SELECT * FROM pg_catalog.pg_authid", "does not exist"),
        ("SELECT set_config('statement_timeout', '0', false)", "set_config() is not allowed"),
        ("SELECT pg_sleep(10)", "pg_sleep() is not allowed"),
        ("SELECT lo_import('/etc/passwd')", "lo_import() is not allowed"),
        ("SELECT pg_read_file('x')", "pg_read_file() is not allowed"),
        ('SELECT * FROM "PersonName" FOR UPDATE', "LOCK is not allowed"),
        ('DELETE FROM "PersonName"', "must be a SELECT"),
    ],
)
def test_verify_refuses_what_a_rule_must_not_do(sql: str, error: str) -> None:
    verdict = rule_schema.verify(sql, person_schema())
    assert not verdict.ok
    assert error in " ".join(verdict.errors)


def test_verify_warns_about_columns_it_cannot_find() -> None:
    schema = person_schema()
    ok = rule_schema.verify(
        'WITH dup AS (SELECT "PersonNumber" FROM "PersonName")\n'
        'SELECT s.line_number, count(*) AS n FROM "PersonName" s JOIN dup d '
        'ON d."PersonNumber" = s."PersonNumber" GROUP BY s.line_number',
        schema,
    )
    assert ok.ok and ok.warnings == [] and ok.tables == ["PersonName"]
    typo = rule_schema.verify("SELECT line_number FROM \"PersonName\" WHERE lastname = ''", schema)
    assert typo.ok and 'lastname is spelt "LastName"' in typo.warnings[0]
    aliased = rule_schema.verify(
        'SELECT s.nope FROM "PersonName" s LEFT JOIN ref_legislation r ON r.bad = s."LastName"',
        schema,
    )
    assert len(aliased.warnings) == 2 and aliased.references == ["ref_legislation"]
    elsewhere = rule_schema.verify("SELECT legislation_code FROM ref_legislation", schema)
    assert 'never reads "PersonName"' in elsewhere.warnings[0]


def test_sql_check_still_allows_ordinary_functions() -> None:
    sql = "SELECT line_number FROM \"PersonName\" WHERE btrim(\"LastName\") = '' OR x ~ '^E'"
    assert sql_check.check(sql).ok


# ------------------------------------------------------------- the sandbox
def staged_people() -> sandbox.Staged:
    schema = person_schema()
    return sandbox.Staged(
        schema.staging,
        [
            {
                "line_number": 2,
                "PersonNumber": "1",
                "EffectiveStartDate": date(2024, 1, 1),
                "LastName": "Ng",
                "Salary": None,
            },
            {
                "line_number": 3,
                "PersonNumber": "1",
                "EffectiveStartDate": date(2024, 1, 1),
                "LastName": " ",
                "Salary": None,
            },
            {
                "line_number": 4,
                "PersonNumber": "2",
                "EffectiveStartDate": date(2999, 1, 1),
                "LastName": "Li",
                "Salary": None,
            },
        ],
    )


def test_sandbox_runs_rules_and_reports_findings(engines: dict[str, Any]) -> None:
    queries = {
        "blank": 'SELECT line_number, "LastName" FROM "PersonName" '
        'WHERE "LastName" IS NULL OR btrim("LastName") = \'\'',
        "future": 'SELECT line_number FROM "PersonName" WHERE "EffectiveStartDate" > CURRENT_DATE',
        "regex": 'SELECT line_number FROM "PersonName" WHERE "PersonNumber" !~ \'^[0-9]+$\'',
        "clean": 'SELECT line_number FROM "PersonName" WHERE line_number < 0 -- none\n',
        "broken": 'SELECT nope FROM "PersonName"',
    }
    out = sandbox.run(engines["app"], [staged_people()], queries, LIMITS)
    assert out["blank"].ok and out["blank"].total == 1
    assert out["blank"].columns == ["line_number", "LastName"]
    assert out["blank"].sample == [["3", " "]]
    assert out["future"].total == 1 and out["future"].sample == [["4"]]
    assert out["regex"].total == 0
    assert out["clean"].ok and out["clean"].total == 0
    assert not out["broken"].ok and "nope" in out["broken"].error


def test_sandbox_caps_findings_and_counts_them_all(engines: dict[str, Any]) -> None:
    capped = sandbox.Limits(LIMITS.password, LIMITS.timeout_ms, 2)
    out = sandbox.run(
        engines["app"],
        [staged_people()],
        {"all": 'SELECT line_number FROM "PersonName"'},
        capped,
    )
    assert out["all"].total == 3 and len(out["all"].sample) == 2


def test_sandbox_stops_a_query_that_runs_too_long(engines: dict[str, Any]) -> None:
    quick = sandbox.Limits(LIMITS.password, 200, 50)
    forever = "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT n FROM r"
    out = sandbox.run(engines["app"], [staged_people()], {"loop": forever}, quick)
    assert not out["loop"].ok and "Stopped after 0.2s" in out["loop"].error


def test_sandbox_with_nothing_to_run(engines: dict[str, Any]) -> None:
    assert sandbox.run(engines["app"], [staged_people()], {}, LIMITS) == {}


@pytest.fixture
def postgres(engines: dict[str, Any]) -> Any:
    engine = engines["app"]
    if engine.dialect.name != "postgresql":
        pytest.skip("the sandbox's security boundary is PostgreSQL's (CI runs this)")
    return engine


def test_postgres_sandbox_is_read_only_and_walled_off(postgres: Any) -> None:
    queries = {
        # The application's tables are out of reach, even by schema name.
        "app": "SELECT * FROM public.runs",
        "catalog": "SELECT * FROM pg_catalog.pg_authid",
        # Nothing can be changed: not even a sequence.
        "write": "SELECT nextval('public.runs_id_seq')",
        "settings": "SELECT set_config('transaction_read_only', 'off', true)",
        "sleep": "SELECT pg_sleep(5)",
        "fine": 'SELECT count(*) AS n FROM "PersonName"',
    }
    quick = sandbox.Limits(LIMITS.password, 300, 50)
    out = sandbox.run(postgres, [staged_people()], queries, quick)
    assert "permission denied" in out["app"].error
    assert "permission denied" in out["catalog"].error
    assert not out["write"].ok
    assert not out["settings"].ok
    assert out["sleep"].error == "Stopped after 0.3s."
    assert out["fine"].ok and out["fine"].sample == [["3"]]
    # The run's schema is gone afterwards.
    with postgres.connect() as conn:
        left = conn.exec_driver_sql(
            "SELECT count(*) FROM pg_namespace WHERE starts_with(nspname, 'run_')"
        ).scalar()
    assert left == 0


def test_postgres_stale_run_schemas_are_swept(postgres: Any) -> None:
    with postgres.begin() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "run_1000_deadbeef"')
    assert sandbox.drop_stale_schemas(postgres) == 1
    assert sandbox.drop_stale_schemas(postgres) == 0


# -------------------------------------------------- Validate and Run rules
def rule_ids(api: Api, *seed_ids: int) -> list[int]:
    """Database ids of the mockup seed's rules (ids differ once sequences move on)."""
    names = {r["id"]: r["name"] for r in SEED["rules"]}
    by_name = {r["name"]: r["id"] for r in api.get("/api/rules").json()}
    return [by_name[names[i]] for i in seed_ids]


def transformed(api: Api, ctx: Ctx, rows: list[list[Any]]) -> None:
    book = xlsx({"PersonName": rows})
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(api, path, book, "worker.xlsx").status_code == 201
    result = api.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert result.status_code == 200, result.text


def test_a_trial_transforms_a_component_that_has_nothing_staged(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A component nobody has transformed has no table to read, and SQL that
    fails on a missing table says nothing about the rule. The trial does the
    transform the analyst would have done and says how many rows that was."""
    analyst = login("user")
    book = xlsx({"PersonName": PERSON_ROWS})
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(analyst, path, book, "worker.xlsx").status_code == 201

    body = {
        "sql": 'SELECT line_number, "LastName" FROM "PersonName" WHERE "LastName" IS NOT NULL',
        "scope": "component",
        "componentId": ctx.person,
        "workspaceId": ctx.workspace["id"],
    }
    tried = analyst.send("POST", "/api/rules/trial", body)
    assert tried.status_code == 200, tried.text
    found = tried.json()
    assert found["ok"] and found["transformed"] == 2
    assert found["records"] == 2 and found["flagged"] == 2

    # Rows that are already staged are left exactly as they are: transforming
    # again would clear what was validated, and a trial must not do that.
    again = analyst.send("POST", "/api/rules/trial", body).json()
    assert again["transformed"] == 0 and again["records"] == 2


def test_a_trial_says_what_is_missing_rather_than_failing_on_a_table(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Nothing uploaded at all: the transform refuses with the sentence that
    says what to do, and the trial carries it instead of a SQL error."""
    analyst = login("user")
    refused = analyst.send(
        "POST",
        "/api/rules/trial",
        {
            "sql": 'SELECT line_number FROM "PersonName"',
            "scope": "component",
            "componentId": ctx.person,
            "workspaceId": ctx.workspace["id"],
        },
    )
    assert refused.status_code == 409
    assert "workbook" in refused.json()["detail"].lower()


def test_unsaved_sql_needs_a_workspace_to_be_tried_on(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    refused = analyst.send(
        "POST",
        "/api/rules/trial",
        {"sql": 'SELECT line_number FROM "PersonName"', "componentId": ctx.person},
    )
    assert refused.status_code == 400


def test_a_rule_is_tried_against_a_workspaces_own_rows(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The library's Test said only that the SQL compiles, against empty
    copies of the tables it names. Asked for a workspace, it reads the rows a
    run reads - through the same view onto the workspace's table - and says
    what the rule would flag and which records those are."""
    analyst = login("user")
    transformed(analyst, ctx, PERSON_ROWS)
    rule = analyst.send(
        "POST",
        "/api/rules",
        {
            "name": "Everyone has a last name",
            "componentId": ctx.person,
            "sql": 'SELECT line_number, "LastName" FROM "PersonName" WHERE "LastName" IS NOT NULL',
        },
    ).json()

    # No workspace: the old answer, and it reads nothing.
    bare = analyst.send("POST", f"/api/rules/{rule['id']}/test").json()
    assert bare["ok"] and bare["records"] == 0 and bare["flagged"] == 0 and bare["sample"] == []

    tried = analyst.send(
        "POST", f"/api/rules/{rule['id']}/test", {"workspaceId": ctx.workspace["id"]}
    )
    assert tried.status_code == 200, tried.text
    found = tried.json()
    assert found["ok"] and found["status"] == "configured"
    assert (found["workspaceName"], found["component"]) == (ctx.workspace["name"], "PersonName")
    assert found["records"] == len(PERSON_ROWS) - 1  # the header is not a record
    assert found["flagged"] == found["records"]  # both rows have a last name
    assert "LastName" in found["columns"]
    assert sorted(row[found["columns"].index("LastName")] for row in found["sample"]) == [
        "Ndiaye",
        "Whitfield",
    ]
    assert not found["capped"]


def test_a_rule_that_flags_nothing_says_so_rather_than_failing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    transformed(analyst, ctx, PERSON_ROWS)
    rule = analyst.send(
        "POST",
        "/api/rules",
        {
            "name": "Nobody is missing a last name",
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "PersonName" WHERE "LastName" IS NULL',
        },
    ).json()

    found = analyst.send(
        "POST", f"/api/rules/{rule['id']}/test", {"workspaceId": ctx.workspace["id"]}
    ).json()
    assert found["ok"] and found["records"] == 2 and found["flagged"] == 0
    assert found["sample"] == []


def test_a_rule_cannot_be_tried_on_a_workspace_you_cannot_see(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The trial reads a customer's records, so it is scoped exactly as a run
    is: a workspace this account is not in does not exist to it."""
    analyst = login("user")
    rule = analyst.send(
        "POST",
        "/api/rules",
        {
            "name": "Outsider trial",
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "PersonName" WHERE "LastName" IS NULL',
        },
    ).json()
    outsider = login("john.doe")
    refused = outsider.send(
        "POST", f"/api/rules/{rule['id']}/test", {"workspaceId": ctx.workspace["id"]}
    )
    assert refused.status_code == 404


def test_validate_passes_clean_data_and_marks_the_component(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    assert (
        analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").status_code == 409
    )  # nothing transformed yet
    transformed(analyst, ctx, PERSON_ROWS)

    response = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert response.status_code == 201, response.text
    run = response.json()
    assert run["status"] == "Passed" and run["kind"] == "validate" and run["records"] == 2
    assert run["executedBy"] == "user" and run["componentName"] == "PersonName"
    checks = {c["name"]: c for c in run["results"]}
    # The seeded common rule "Required Values" is attached, so it reports
    # that check instead of the built-in copy - under the library's name for
    # it, which is the one an analyst turned on.
    assert checks["Required Values"]["status"] == "Passed"
    assert checks["User keys are unique"]["status"] == "Passed"
    assert checks["Dates and numbers are readable"]["status"] == "Passed"
    legislation = next(c for c in run["results"] if "ref_legislation" in c["message"])
    assert legislation["status"] == "Skipped"
    assert all(c["status"] in ("Passed", "Skipped") for c in run["results"])

    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"]

    # Transforming again means the validated rows are gone.
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is None


def test_validate_reports_findings_with_evidence(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    rows = [
        PERSON_ROWS[0],
        ["100023", "Whitfield", "Marta", datetime(2024, 1, 15), "GB", "GLOBAL"],
        ["100023", "Whitfield", "Marta", datetime(2024, 1, 15), "GB", "GLOBAL"],  # duplicate key
        ["100025", "", "Ana", "31/31/2024", "GB", "GLOBAL"],  # no last name, bad date
        ["", "Okafor", "Chidi", datetime(2999, 1, 1), "GB", "GLOBAL"],  # no number, future
    ]
    transformed(analyst, ctx, rows)
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert run["status"] == "Failed" and run["records"] == 4
    checks = {c["name"]: c for c in run["results"]}
    keys = checks["User keys are unique"]
    assert keys["status"] == "Failed" and keys["findings"] == 1
    assert keys["columns"][0] == "line_number" and keys["sample"][0][0] == "2"
    types = checks["Dates and numbers are readable"]
    assert types["status"] == "Failed" and types["sample"] == [
        ["4", "EffectiveStartDate", "31/31/2024"]
    ]
    failed = [c for c in run["results"] if c["status"] == "Failed"]
    assert run["findings"] == sum(c["findings"] for c in failed)
    by_rule = {c["ruleId"]: c for c in run["results"] if c["ruleId"]}
    present, not_future = rule_ids(analyst, 1, 2)
    assert by_rule[present]["findings"] == 1  # person number present
    assert by_rule[not_future]["findings"] == 1  # start date not in the future
    assert "Nothing" not in by_rule[present]["message"]

    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is None

    # Findings stay out of the audit trail: counts only.
    admin = login("admin")
    detail = admin.get(f"/api/runs/{run['id']}").json()
    assert detail["results"] == run["results"]


def test_run_rules_runs_only_the_rules(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    transformed(analyst, ctx, PERSON_ROWS)
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/run-rules").json()
    assert run["kind"] == "rules"
    # The four the seed attached, and Lookup Validation (14), which every
    # component in a workspace is given and which Run rules therefore runs:
    # it is a rule like the rest now, not a thing Validate did on the side
    # (`charlie.services.built_ins`).
    assert {c["ruleId"] for c in run["results"]} == set(rule_ids(analyst, 1, 2, 6, 8, 14))
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is None  # rules alone don't validate


def test_run_history_follows_workspace_access(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    transformed(analyst, ctx, PERSON_ROWS)
    first = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    second = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/run-rules").json()

    mine = analyst.get(f"{ctx.base}/components/{ctx.person}/runs").json()
    assert [r["id"] for r in mine] == [second["id"], first["id"]]  # newest first
    history = login("admin").get("/api/runs").json()
    assert {r["id"] for r in history} >= {first["id"], second["id"]}
    assert history[0]["workspaceName"] == ctx.workspace["name"]

    outsider = login("Priya")  # not a member of this workspace
    assert first["id"] not in {r["id"] for r in outsider.get("/api/runs").json()}
    assert outsider.get(f"/api/runs/{first['id']}").status_code == 404
    assert login("admin").get("/api/runs/999999").status_code == 404
    assert login("admin").get("/api/overview").json()["runs"] == 2


# ----------------------------------------------------- the library's Test
def test_library_test_runs_the_sql_against_empty_tables(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    schema = analyst.get(f"/api/rules/schema?componentId={ctx.person}").json()
    assert schema["stagingTable"] == "PersonName"
    assert "ref_legislation" in [t["name"] for t in schema["tables"]]

    body = {
        "name": "Typo",
        "componentId": ctx.person,
        "sql": 'SELECT line_number FROM "PersonName" WHERE nickname IS NULL',
    }
    verdict = analyst.send("POST", "/api/rules/verify", body).json()
    assert verdict["ok"] and 'nickname is not a column of "PersonName"' in (verdict["warnings"][0])
    rule = analyst.send("POST", "/api/rules", body).json()
    check = analyst.send("POST", f"/api/rules/{rule['id']}/test").json()
    assert not check["ok"] and check["status"] == "draft"
    assert "It doesn't run" in check["errors"][0] and "nickname" in check["errors"][0]

    fixed = (
        'SELECT s.line_number FROM "PersonName" s LEFT JOIN ref_legislation r '
        'ON r.legislation_code = s."LegislationCode" WHERE r.legislation_code IS NULL'
    )
    analyst.send("PATCH", f"/api/rules/{rule['id']}", {"sql": fixed})
    check = analyst.send("POST", f"/api/rules/{rule['id']}/test").json()
    assert check["ok"] and check["status"] == "configured", check
    assert check["tables"] == ["PersonName", "ref_legislation"]

    common = next(r for r in analyst.get("/api/rules").json() if r["scope"] == "common")
    assert analyst.send("POST", f"/api/rules/{common['id']}/test").json()["ok"]


# ---------------------------------------------------------- the assistant
class FakeMessages:
    def __init__(self, replies: list[Any]) -> None:
        self.replies, self.calls = list(replies), []  # type: list[Any], list[dict[str, Any]]

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


def reply(payload: dict[str, str] | str, stop: str = "end_turn") -> Any:
    text = payload if isinstance(payload, str) else json.dumps(payload)
    return SimpleNamespace(
        stop_reason=stop,
        model="claude-opus-5",
        content=[
            SimpleNamespace(type="thinking", thinking=""),
            SimpleNamespace(type="text", text=text),
        ],
        usage=SimpleNamespace(input_tokens=100, output_tokens=20),
    )


GOOD = {
    "sql": 'SELECT line_number, "LastName"\nFROM "PersonName"\nWHERE "LastName" IS NULL',
    "explanation": "Flags records with no last name.",
}


@pytest.fixture
def models(app_db: Session) -> list[AiModel]:
    rows = [
        AiModel(
            name="SQL Author",
            model_id="claude-opus-5",
            effort="medium",
            max_tokens=16000,
            active=True,
        ),
        AiModel(name="Fast Drafter", model_id="claude-haiku-4-5", effort="low", max_tokens=4000),
    ]
    app_db.add_all(rows)
    app_db.commit()
    return rows


@pytest.fixture(autouse=True)
def _restore_anthropic_client() -> Iterator[None]:
    """`llm.anthropic_client` is the seam a model's SDK client is built
    through, so a test that replaces it has to put it back."""
    original = llm.anthropic_client
    yield
    llm.anthropic_client = original


def with_claude(api: Api, replies: list[Any]) -> FakeMessages:
    """A stand-in for the SDK, and a key for whichever model asks.

    The key belongs to the model now rather than the server, so turning the
    assistant on in a test means answering for one.
    """
    messages = FakeMessages(replies)
    fake = SimpleNamespace(beta=SimpleNamespace(messages=messages))
    llm.anthropic_client = lambda key, base: fake  # type: ignore[assignment]
    api.client.app.dependency_overrides[get_key] = lambda: (  # type: ignore[attr-defined]
        lambda model: "test-key"
    )
    return messages


def without_a_key(api: Api) -> None:
    api.client.app.dependency_overrides[get_key] = lambda: (  # type: ignore[attr-defined]
        lambda model: ""
    )


def ask(api: Api, ctx: Ctx, request: str = "Last name must be present") -> Any:
    return api.send("POST", "/api/ai/sql", {"componentId": ctx.person, "request": request})


def test_assistant_writes_verified_sql(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel], app_db: Session
) -> None:
    analyst = login("user")
    calls = with_claude(analyst, [reply(GOOD)])
    response = ask(analyst, ctx)
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["sql"] == GOOD["sql"] and draft["rounds"] == 1
    assert draft["verification"]["ok"] and draft["model"] == "claude-opus-5"

    [call] = calls.calls
    assert call["model"] == "claude-opus-5"
    assert call["thinking"] == {"type": "adaptive"}
    assert call["output_config"]["effort"] == "medium"
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert call["fallbacks"] == "default" and call["betas"] == ["server-side-fallback-2026-07-01"]
    assert 'CREATE TABLE "PersonName"' in call["system"]
    assert "Last name must be present" in call["messages"][0]["content"]

    # The prompt and the answer are both in the audit trail.
    event = app_db.scalars(select(AuditEvent).where(AuditEvent.action == "ai sql")).one()
    assert event.actor_name == "user"
    assert event.after is not None
    assert event.after["request"] == "Last name must be present"
    assert event.after["sql"] == GOOD["sql"] and event.after["usage"]["input_tokens"] == 100


def test_assistant_repairs_sql_that_fails_verification(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    bad = {"sql": "SELECT * FROM people", "explanation": "x"}
    calls = with_claude(analyst, [reply(bad), reply(GOOD)])
    draft = ask(analyst, ctx).json()
    assert draft["rounds"] == 2 and draft["verification"]["ok"]
    repair = calls.calls[1]["messages"]
    assert repair[1]["role"] == "assistant"
    assert "Table people does not exist" in repair[2]["content"]

    # Still wrong after the repair: the draft comes back, marked unverified.
    with_claude(analyst, [reply(bad), reply(bad)])
    draft = ask(analyst, ctx).json()
    assert draft["rounds"] == 2 and not draft["verification"]["ok"]


def request_error(cls: type[anthropic.APIStatusError], code: int) -> anthropic.APIStatusError:
    request = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
    return cls("x", response=httpx2.Response(code, request=request), body=None)


@pytest.mark.parametrize(
    ("failure", "status", "message"),
    [
        (reply(GOOD, stop="refusal"), 422, "declined"),
        (reply(GOOD, stop="max_tokens"), 502, "cut off"),
        (reply("not json"), 502, "expected shape"),
        (request_error(anthropic.AuthenticationError, 401), 503, "API key"),
        (request_error(anthropic.RateLimitError, 429), 429, "busy"),
        (request_error(anthropic.NotFoundError, 404), 503, "active model"),
        (request_error(anthropic.InternalServerError, 500), 502, "problem"),
        (request_error(anthropic.BadRequestError, 400), 502, "couldn't answer"),
    ],
)
def test_assistant_failures_are_explained_and_audited(
    login: Callable[[str], Api],
    ctx: Ctx,
    models: list[AiModel],
    app_db: Session,
    failure: Any,
    status: int,
    message: str,
) -> None:
    analyst = login("user")
    with_claude(analyst, [failure])
    response = ask(analyst, ctx)
    assert response.status_code == status and message in response.json()["detail"]
    event = app_db.scalars(select(AuditEvent).where(AuditEvent.action == "ai sql")).one()
    assert event.after is not None and message in event.after["error"]
    admin = login("admin")
    with_claude(admin, [])
    assert message in admin.get("/api/ai/status").json()["lastError"]


def test_assistant_is_rate_limited_per_person(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    with_claude(analyst, [reply(GOOD)] * 4)
    assert [ask(analyst, ctx).status_code for _ in range(4)] == [200, 200, 200, 429]
    admin = login("admin")
    with_claude(admin, [reply(GOOD)])
    assert ask(admin, ctx).status_code == 200  # someone else's allowance


def test_assistant_is_off_without_a_key(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    """The key belongs to the model now, so the note names the model rather
    than a variable in the server's environment."""
    analyst = login("user")
    without_a_key(analyst)
    status = analyst.get("/api/ai/status").json()
    assert not status["configured"]
    assert "has no API key" in status["note"] and models[0].name in status["note"]
    assert ask(analyst, ctx).status_code == 503


def test_haiku_gets_no_thinking_or_effort(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    admin = login("admin")
    haiku = models[1]
    listing = admin.send("PATCH", f"/api/ai/models/{haiku.id}", {"active": True}).json()
    assert [m["active"] for m in listing] == [False, True]
    assert listing[1]["supportsEffort"] is False
    calls = with_claude(admin, [reply(GOOD)])
    assert ask(admin, ctx).status_code == 200
    [call] = calls.calls
    assert "thinking" not in call and "effort" not in call["output_config"]
    assert "fallbacks" not in call
    assert admin.get("/api/ai/status").json()["activeModel"] == "claude-haiku-4-5"


def test_only_administrators_change_models(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    admin, analyst = login("admin"), login("user")
    author, haiku = models
    assert (
        analyst.send("PATCH", f"/api/ai/models/{author.id}", {"effort": "high"}).status_code == 403
    )
    changed = admin.send("PATCH", f"/api/ai/models/{author.id}", {"effort": "xhigh"}).json()
    assert changed[0]["effort"] == "xhigh"
    assert admin.send("PATCH", f"/api/ai/models/{haiku.id}", {"effort": "high"}).status_code == 400
    assert admin.send("PATCH", f"/api/ai/models/{author.id}", {"effort": "huge"}).status_code == 422
    assert admin.send("PATCH", "/api/ai/models/9999", {"active": True}).status_code == 404
    assert [m["name"] for m in analyst.get("/api/ai/models").json()] == [
        "SQL Author",
        "Fast Drafter",
    ]


# ----------------------------------------- the model library (add/try/delete)
# Anthropic releases models faster than Charlie ships, so administrators keep
# this list themselves, the way they keep the Report Library.
NEW_MODEL = {
    "name": "Fable 5.1",
    "modelId": "claude-fable-5-1",
    "role": "Long multi-table rules",
    "category": "review",
    "effort": "high",
    "maxTokens": 24000,
}


def test_an_administrator_adds_a_model_without_a_new_build(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    admin, analyst = login("admin"), login("user")
    assert analyst.send("POST", "/api/ai/models", NEW_MODEL).status_code == 403

    made = admin.send("POST", "/api/ai/models", NEW_MODEL)
    assert made.status_code == 201, made.text
    added = next(m for m in made.json() if m["modelId"] == "claude-fable-5-1")
    assert added["category"] == "review" and added["maxTokens"] == 24000
    assert added["createdBy"] == "admin" and added["createdAt"]
    # Added, not activated: the assistant does not change hands by surprise.
    assert added["active"] is False
    assert admin.get("/api/ai/status").json()["activeModel"] == "claude-opus-5"


def test_a_model_is_listed_once(login: Callable[[str], Api], models: list[AiModel]) -> None:
    admin = login("admin")
    again = admin.send("POST", "/api/ai/models", {**NEW_MODEL, "modelId": "claude-opus-5"})
    assert again.status_code == 409 and "already in the library" in again.json()["detail"]
    # And the same on a rename.
    clash = admin.send("PATCH", f"/api/ai/models/{models[1].id}", {"modelId": "claude-opus-5"})
    assert clash.status_code == 409


def test_a_model_is_edited_like_a_report(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    admin = login("admin")
    author = models[0]
    edited = admin.send(
        "PATCH",
        f"/api/ai/models/{author.id}",
        {"name": "Rule Author", "role": "English to PostgreSQL", "category": "drafting"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()[0]["name"] == "Rule Author"
    assert edited.json()[0]["category"] == "drafting"
    # An effort set on a model that has none is refused outright, even when
    # the rename that would make it so arrives in the same request.
    both = admin.send(
        "PATCH", f"/api/ai/models/{author.id}", {"modelId": "claude-haiku-4-5-x", "effort": "high"}
    )
    assert both.status_code == 400
    assert admin.get("/api/ai/models").json()[0]["modelId"] == "claude-opus-5"


def test_the_active_model_cannot_be_deleted_out_from_under_the_assistant(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    admin = login("admin")
    author, haiku = models
    refused = admin.send("DELETE", f"/api/ai/models/{author.id}")
    assert refused.status_code == 409 and "active model" in refused.json()["detail"]

    admin.send("PATCH", f"/api/ai/models/{haiku.id}", {"active": True})
    assert admin.send("DELETE", f"/api/ai/models/{author.id}").status_code == 204
    assert [m["name"] for m in admin.get("/api/ai/models").json()] == ["Fast Drafter"]
    assert admin.get("/api/ai/status").json()["activeModel"] == "claude-haiku-4-5"


def test_trying_a_model_sends_the_settings_a_real_request_sends(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    """The point of Try: the effort, the thinking and the fallback beta are
    what a newly added model id is most likely to reject."""
    admin = login("admin")
    calls = with_claude(admin, [reply(GOOD)])

    tried = admin.send("POST", f"/api/ai/models/{models[0].id}/try")

    assert tried.status_code == 200, tried.text
    answer = tried.json()
    assert answer["ok"] and answer["sql"] == GOOD["sql"]
    assert answer["usage"]["output_tokens"] == 20
    [call] = calls.calls
    assert call["model"] == "claude-opus-5"
    assert call["thinking"] == {"type": "adaptive"}
    assert call["output_config"]["effort"] == "medium"
    assert call["betas"] == ["server-side-fallback-2026-07-01"]
    # Nothing is saved: a try is a question, not a rule.
    assert not [r for r in admin.get("/api/rules").json() if r["generatedBy"] == "claude"]


def test_a_model_that_claude_does_not_know_says_so_against_the_row(
    login: Callable[[str], Api], models: list[AiModel]
) -> None:
    """A wrong model id is the common mistake when adding one by hand. It
    belongs on the row, and it is a failed request too, so the browser's
    network tab shows it as one - with the reason as `detail`, as any other."""
    admin = login("admin")
    with_claude(admin, [request_error(anthropic.NotFoundError, 404)])

    tried = admin.send("POST", f"/api/ai/models/{models[0].id}/try")

    assert tried.status_code == 503, tried.text
    assert tried.json()["ok"] is False
    assert "doesn't recognise" in tried.json()["error"]
    assert tried.json()["detail"] == tried.json()["error"]
    assert "doesn't recognise" in admin.get("/api/ai/status").json()["lastError"]


def test_trying_a_model_needs_a_key(login: Callable[[str], Api], models: list[AiModel]) -> None:
    """The key is the model's now, so the message names the model."""
    admin = login("admin")
    without_a_key(admin)
    off = admin.send("POST", f"/api/ai/models/{models[0].id}/try")
    assert off.status_code == 400 and "has no API key" in off.json()["detail"]


# ---------------------------------------------- the Rules library's NLP tab
# Plain English in, a rule that has been run in, corrected by its own errors.
RUNNABLE = {
    "sql": 'SELECT line_number, "LastName"\nFROM "PersonName"\nWHERE "LastName" IS NULL',
    "explanation": "Flags records with no last name.",
}
# Verifies (the table and columns are real) but PostgreSQL will not run it:
# only executing against rows finds this, which is the point of the tab.
WONT_RUN = {
    "sql": 'SELECT line_number, no_such_fn("LastName")\nFROM "PersonName"',
    "explanation": "Flags bad last names.",
}
# Runs, but the findings do not say which line they came from.
NO_LINE = {
    "sql": 'SELECT "LastName"\nFROM "PersonName"\nWHERE "LastName" IS NULL',
    "explanation": "Flags records with no last name.",
}


def nlp(api: Api, ctx: Ctx, request: str = "Last name must be present", **extra: Any) -> Any:
    return api.send(
        "POST", "/api/ai/rule", {"componentId": ctx.person, "request": request, **extra}
    )


def test_the_nlp_tab_runs_the_query_before_offering_it(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    with_claude(analyst, [reply(RUNNABLE)])

    answer = nlp(analyst, ctx)

    assert answer.status_code == 200, answer.text
    draft = answer.json()
    assert draft["ok"] and draft["sql"] == RUNNABLE["sql"]
    assert len(draft["rounds"]) == 1
    [only] = draft["rounds"]
    assert only["ok"] and only["errors"] == []
    # It really ran, against rows of the component's own shape: it flagged
    # the one whose last name is NULL (and not the one that is merely blank,
    # which is exactly the kind of gap running the query is meant to expose).
    assert only["findings"] == 1
    assert draft["testRows"] == 6


def test_how_many_passes_a_rule_gets_is_the_models_own_setting(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel], app_db: Session
) -> None:
    """The rule editor used to ask the analyst, in a dropdown beside the box
    where a rule is described. How many times it is worth handing a model its
    own errors is a property of the model, so it is set with the model and the
    request carries nothing."""
    models[0].attempts = 2
    app_db.commit()
    analyst = login("user")
    # Three bad answers, and only two of them are ever asked for.
    calls = with_claude(analyst, [reply(WONT_RUN), reply(WONT_RUN), reply(RUNNABLE)])

    draft = nlp(analyst, ctx).json()

    assert not draft["ok"]
    assert len(draft["rounds"]) == 2 and len(calls.calls) == 2

    # A request may still name its own, for anything that needs to.
    calls = with_claude(analyst, [reply(WONT_RUN), reply(RUNNABLE)])
    again = nlp(analyst, ctx, rounds=2).json()
    assert again["ok"] and len(again["rounds"]) == 2


def test_a_query_that_verifies_but_will_not_run_is_sent_back_to_the_same_model(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    """The round robin: one model, corrected with its own errors. Static
    verification passes this SQL - every name in it is real - so only
    executing it finds the problem."""
    analyst = login("user")
    calls = with_claude(analyst, [reply(WONT_RUN), reply(RUNNABLE)])

    draft = nlp(analyst, ctx).json()

    assert draft["ok"] and draft["sql"] == RUNNABLE["sql"]
    assert [r["ok"] for r in draft["rounds"]] == [False, True]
    assert "does not run" in draft["rounds"][0]["errors"][0]
    # The same model was asked again, and told what went wrong.
    assert [c["model"] for c in calls.calls] == ["claude-opus-5", "claude-opus-5"]
    correction = calls.calls[1]["messages"][-1]["content"]
    assert "was rejected" in correction and "does not run" in correction


def test_a_query_that_does_not_name_the_line_is_sent_back(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    with_claude(analyst, [reply(NO_LINE), reply(RUNNABLE)])

    draft = nlp(analyst, ctx).json()

    assert draft["ok"]
    assert "does not select line_number" in draft["rounds"][0]["errors"][0]


def test_the_trail_is_kept_even_when_every_round_fails(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    """Three goes, all bad. The tab shows what was tried rather than one
    bare failure, so the requirement can be reworded."""
    analyst = login("user")
    with_claude(analyst, [reply(WONT_RUN), reply(WONT_RUN), reply(WONT_RUN)])

    draft = nlp(analyst, ctx, rounds=3).json()

    assert draft["ok"] is False
    assert [r["attempt"] for r in draft["rounds"]] == [1, 2, 3]
    assert all(not r["ok"] for r in draft["rounds"])
    assert draft["verification"]["ok"] is False


def test_the_rounds_asked_for_are_the_rounds_taken(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    calls = with_claude(analyst, [reply(WONT_RUN), reply(WONT_RUN)])
    assert nlp(analyst, ctx, rounds=1).json()["ok"] is False
    assert len(calls.calls) == 1  # asked once, as told
    assert nlp(analyst, ctx, rounds=9).status_code == 422


def test_the_nlp_tab_needs_the_assistant_turned_on(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel]
) -> None:
    analyst = login("user")
    without_a_key(analyst)
    assert nlp(analyst, ctx).status_code == 503


def test_test_rows_match_the_schema_and_include_a_blank() -> None:
    """The rows are built from the component's own columns, with one blank
    so a required-value rule has something to catch."""
    from charlie.services import nlp_rules, rule_schema

    table = rule_schema.Table(
        name="stg_demo",
        description="",
        columns=(
            rule_schema.Column("line_number", "integer"),
            rule_schema.Column("LastName", "varchar(150)"),
            rule_schema.Column("hire_date", "date"),
            rule_schema.Column("Salary", "numeric(18,2)"),
        ),
    )
    staged = nlp_rules.sample(table)
    assert len(staged.rows) == nlp_rules.ROWS
    assert [r["line_number"] for r in staged.rows] == [1, 2, 3, 4, 5, 6]
    # Both kinds of missing, because a required-value rule must catch both.
    assert staged.rows[nlp_rules.BLANK_ROW]["LastName"] == ""
    assert staged.rows[nlp_rules.NULL_ROW]["LastName"] is None
    assert staged.rows[nlp_rules.NULL_ROW]["hire_date"] is None
    dates = [r["hire_date"] for i, r in enumerate(staged.rows) if i != nlp_rules.NULL_ROW]
    assert all(isinstance(d, date) for d in dates)


def test_the_loop_stops_before_the_proxy_would_drop_it(
    login: Callable[[str], Api], ctx: Ctx, models: list[AiModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Four rounds of model call plus sandbox run can outlast nginx's
    proxy_read_timeout. A new round is only started if there is time for it,
    so the answer comes back with its trail instead of the connection being
    dropped with the work already paid for."""
    analyst = login("user")
    calls = with_claude(
        analyst, [reply(WONT_RUN), reply(WONT_RUN), reply(WONT_RUN), reply(WONT_RUN)]
    )
    # Each round appears to take a minute; the budget is 100 seconds.
    clock = iter([0.0, 60.0, 120.0, 180.0, 240.0])
    monkeypatch.setattr(assistant, "_now", lambda: next(clock))

    draft = nlp(analyst, ctx, rounds=4).json()

    assert draft["ok"] is False
    # Two rounds: the first leaves 60s spent (under budget), the second 120s.
    assert len(calls.calls) == 2 and len(draft["rounds"]) == 2
    assert "Charlie stopped after 2 of 4 attempts" in " ".join(draft["verification"]["errors"])


def test_the_servers_key_does_not_follow_a_model_to_another_endpoint(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, models: list[AiModel]
) -> None:
    """ANTHROPIC_API_KEY is the fallback for a model still pointed at
    Anthropic. A model carrying a base_url points wherever an administrator
    chose, and handing the server's key to that address would turn
    "configure a model" into "read the server's key".
    """
    from charlie.config import Settings
    from charlie.routers.ai import get_key

    settings = Settings(env="test", anthropic_api_key="sk-the-servers-key")
    key_for = get_key(settings)

    author = models[0]
    assert key_for(author) == "sk-the-servers-key", "its own endpoint, so the fallback applies"

    author.base_url = "https://somewhere-else.example/v1"
    app_db.commit()
    assert key_for(author) == "", "the fallback does not follow it"


def test_the_schema_carries_a_prompt_to_hand_another_assistant(
    login: Callable[[str], Api],
) -> None:
    """The one thing an author's own ChatGPT cannot know is the spelling.

    So the console hands it over: what a rule has to be, in the same words
    the built-in assistant is given, and this component's tables as DDL with
    every name written as a rule has to write it.
    """
    api = login("admin")
    component = api.get("/api/catalog").json()[0]["businessObjects"][0]["components"][0]
    prompt = api.get(f"/api/rules/schema?componentId={component['id']}").json()["prompt"]

    # The house rules, not a second set of them.
    assert assistant.HOUSE_RULES in prompt
    # The schema, spelt as PostgreSQL needs it.
    assert 'CREATE TABLE "PersonName" (' in prompt
    assert '"PersonNumber"' in prompt and "line_number" in prompt
    # The console's own brace, and the table it stands for here: a rule
    # written with it survives being moved, and nobody writes a brace they
    # have not been told about.
    assert "{component}" in prompt and 'FROM {component}` and `FROM "PersonName"' in prompt
    # And an answer a person can read, rather than the JSON a program reads.
    assert "SQL code block" in prompt and "JSON" not in prompt
