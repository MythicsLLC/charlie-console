"""A rule's three verdicts: what its findings mean, whether the records it
flags still load, and what to tell the analyst about each one (a0024, a0029).

The .dat is the point of all three. An error rejects the records it flags and
the rest of the component loads without them; a warning reports and keeps
nothing out; and the flag overrules either, which on an error means "load
them anyway" and is the one case where a finding still stops everything. So
these tests check the file as well as the run.
"""

from collections.abc import Callable
from datetime import datetime
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import AuditEvent, CheckStatus, Rule, RuleSeverity, RunStatus
from charlie.services import reasons, rule_schema, sandbox, validation
from charlie.services.rule_schema import AttrShape
from tests.conftest import PERSON_ROWS, Api, Ctx, state_of, upload, xlsx
from tests.test_runs import LIMITS, person_schema, staged_people

# A fourth record, clean by every built-in and seeded rule, that the rules
# below single out: the run has to pass for a .dat to be built from it.
MARKED = ["100025", "Okafor", "Chidi", datetime(2024, 3, 1), "US", "GLOBAL"]
ROWS: list[list[Any]] = [*PERSON_ROWS, MARKED]

# Line 1 of the .dat is METADATA, so the records are lines 2, 3 and 4 and the
# marked one is the last.
MARKED_LINE = 4

FLAG_US = (
    'SELECT line_number, "PersonNumber", "LegislationCode"\n'
    'FROM "PersonName"\nWHERE "LegislationCode" = \'US\''
)


def transformed(api: Api, ctx: Ctx, rows: list[list[Any]]) -> None:
    book = xlsx({"PersonName": rows})
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(api, path, book, "worker.xlsx").status_code == 201
    assert api.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200


def library_rule(admin: Api, ctx: Ctx, sql: str = FLAG_US, **settings: Any) -> int:
    """A component rule, tested, approved and attached to the workspace."""
    body = {
        "name": settings.pop("name", "Legislation is US"),
        "description": "Flags the records loaded against the wrong legislation",
        "componentId": ctx.person,
        "sql": sql,
        **settings,
    }
    created = admin.send("POST", "/api/rules", body)
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    checked = admin.send("POST", f"/api/rules/{rule_id}/test").json()
    assert checked["ok"], checked
    assert admin.send("POST", f"/api/rules/{rule_id}/approve", {"note": ""}).status_code == 200
    attached = admin.send(
        "POST", f"{ctx.base}/components/{ctx.person}/rules", {"ruleIds": [rule_id]}
    )
    assert attached.status_code == 201, attached.text
    return rule_id


def check_of(run: dict[str, Any], rule_id: int) -> dict[str, Any]:
    return next(c for c in run["results"] if c["ruleId"] == rule_id)


def dat_records(api: Api, ctx: Ctx) -> list[str]:
    """The MERGE lines of the component's own .dat, without the METADATA."""
    response = api.client.get(f"{ctx.base}/components/{ctx.person}/dat/download")
    assert response.status_code == 200, response.text
    return [line for line in response.text.splitlines() if line.startswith("MERGE")]


# --------------------------------------------------------------- the reason
def person_table() -> rule_schema.Table:
    return rule_schema.staging_table(
        "PersonName",
        [
            AttrShape("PersonNumber", "VARCHAR", False, True),
            AttrShape("LastName", "VARCHAR", True, False),
        ],
    )


def test_a_reason_fills_in_the_values_the_record_holds() -> None:
    table = person_table()
    rendered = reasons.render(
        "{PersonNumber} has no last name ({LastName})",
        ["PersonNumber", "LastName"],
        ["100025", ""],
        table,
    )
    # The empty one reads as blank rather than as a gap in the sentence, which
    # is the whole reason a reason exists.
    assert rendered == "100025 has no last name ((blank))"
    # The column's own name works as well as the attribute's: it is what the
    # author's SQL says.
    assert reasons.render("{PersonNumber}", ["PersonNumber"], ["100025"], table) == "100025"
    # Something the query did not return cannot be filled in, and says so
    # rather than reading as empty.
    assert reasons.render("{LastName}", ["PersonNumber"], ["100025"], table) == "?"


def test_a_reason_names_the_table_and_the_column() -> None:
    """How the editor offers a column, and how SQL reads one. The bare column
    and the attribute still work: rules were written with them."""
    table = person_table()
    assert (
        reasons.render("{PersonName.PersonNumber}", ["PersonNumber"], ["100025"], table) == "100025"
    )
    assert reasons.unknown("{PersonName.PersonNumber}", table) == []
    # `staging` is the same rows under the name a rule past one component
    # reads them by, so a reason written there renders against the component
    # the run put in it.
    assert reasons.render("{staging.PersonNumber}", ["PersonNumber"], ["100025"], table) == "100025"
    assert reasons.unknown("{staging.LastName}", table) == []
    # Another table is something this rule will never have in hand.
    assert reasons.unknown("{Other.PersonNumber}", table) == ["Other.PersonNumber"]
    assert reasons.unknown("{PersonName.nickname}", table) == ["PersonName.nickname"]
    # And the SQL still has to return it.
    assert reasons.absent("{PersonName.LastName}", table, {"PersonNumber"}) == [
        "PersonName.LastName"
    ]


def test_a_reason_is_checked_against_the_component_and_the_sql() -> None:
    table = person_table()
    assert reasons.unknown("{PersonNumber} and {Nickname}", table) == ["Nickname"]
    assert reasons.unknown("{PersonNumber}", table) == []
    # The SQL returns \"PersonNumber\" only, so a reason naming LastName would
    # render as `?`: refused at the library instead.
    assert reasons.absent("{LastName}", table, {"line_number", "PersonNumber"}) == ["LastName"]
    # A query that does not say what it returns gets no opinion.
    assert reasons.absent("{LastName}", table, None) == []


def test_the_run_renders_the_reason_for_every_flagged_record(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, reason="{PersonNumber} is loaded as {LegislationCode}")
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["findings"] == 1
    assert check["reasons"] == ["100025 is loaded as US"]


def test_a_reason_naming_an_attribute_the_component_has_not_is_refused(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Nonsense reason",
            "componentId": ctx.person,
            "sql": FLAG_US,
            "reason": "{Nickname} is wrong",
        },
    )
    assert refused.status_code == 400
    assert "{Nickname}" in refused.json()["detail"]
    # And what it could have said, in the words the table uses.
    assert "PersonNumber" in refused.json()["detail"]


def test_a_reason_the_sql_does_not_return_is_refused(login: Callable[[str], Api], ctx: Ctx) -> None:
    """Rendering it would be `?` on every record, which is no use to anyone."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Unfillable reason",
            "componentId": ctx.person,
            "sql": 'SELECT line_number FROM "PersonName" WHERE "LegislationCode" = \'US\'',
            "reason": "{PersonNumber} is wrong",
        },
    )
    assert refused.status_code == 400
    assert "does not return" in refused.json()["detail"]


def test_an_approved_rule_can_still_be_tested(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The library offers Test on every rule, approved ones included.

    An approved rule is the one most worth trying: it is the one running
    against people's loads, and the rows it was proved against may have been
    loaded and wiped a dozen times since. A test reads rows in a sandbox, so
    it costs nothing and takes nothing away - least of all the approval.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx)  # tested, approved and attached
    transformed(analyst, ctx, ROWS)

    again = admin.send(
        "POST",
        f"/api/rules/{rule_id}/test",
        {"workspaceId": ctx.workspace["id"], "componentId": ctx.person},
    )
    assert again.status_code == 200, again.text
    assert again.json()["ok"] is True
    # Still approved, and still the rule the workspaces are running.
    assert again.json()["status"] == "approved"

    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["status"] == "approved"
    # And the stamp moved: this is what testing an approved rule is for.
    assert out["testedWorkspaceName"] == ctx.workspace["name"]
    actions = [e["action"] for e in admin.get(f"/api/rules/{rule_id}/history").json()]
    assert actions == ["test", "approve", "test"]


# ------------------------------------------------- what the library shows
def test_a_rule_carries_its_own_history_and_where_it_is_used(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The two things the library shows about a rule beside the rule itself.

    Both are read out of what the console already records - the audit trail
    and the attachments - so neither can disagree with it, and both are
    scoped: an analyst sees the workspaces they are a member of.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx)  # tested, approved and attached

    history = admin.get(f"/api/rules/{rule_id}/history").json()
    # Newest first: approved after tested.
    assert [e["action"] for e in history] == ["approve", "test"]
    tested = history[-1]
    assert tested["by"] == "admin" and tested["status"] == "configured"
    # Tested against the empty tables the schema describes, which is a weaker
    # claim than a workspace's rows - and the trail says which it was, in the
    # words it recorded at the time.
    assert tested["workspace"] == "test rows"

    usage = analyst.get(f"/api/rules/{rule_id}/usage").json()
    assert len(usage) == 1
    assert usage[0]["workspaceName"] == ctx.workspace["name"]
    assert usage[0]["componentName"] == "PersonName"
    assert usage[0]["active"] is True


def test_a_rule_nobody_has_touched_has_nothing_to_show(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    created = admin.send(
        "POST",
        "/api/rules",
        {"name": "Untouched", "description": "", "componentId": ctx.person, "sql": FLAG_US},
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    # Creating one is not something that happened *to* it: the history is
    # what it has been put through - tested, approved, sent back.
    assert admin.get(f"/api/rules/{rule_id}/history").json() == []
    assert admin.get(f"/api/rules/{rule_id}/usage").json() == []
    assert admin.get("/api/rules/99999/history").status_code == 404


# ------------------------------------------------------------- the severity
def test_a_warning_reports_its_records_and_the_load_goes_ahead(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, severity="warning")
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["status"] == "Warning" and check["findings"] == 1
    assert check["severity"] == "warning"
    # The run passed with a finding against it: the component is validated and
    # a .dat can be built, which is the whole difference from an error.
    assert run["status"] == "Passed"
    assert run["findings"] == 1 and run["warnings"] == 1
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is not None


def test_an_error_rejects_its_records_and_the_rest_of_the_component_loads(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The default, and the point of saying error at all (a0029).

    An error used to fail its run, and a failed run clears `validated_at`,
    which took the whole component out of the .dat - the good records with
    the bad. One flagged row held back the other nine thousand, and the only
    way to load them was to call the rule a warning, which says the opposite
    of what its author meant.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx)
    written = admin.get("/api/rules").json()[-1]
    # Written as an error with nothing said about the file: the records it
    # flags are rejected, because that is what the severity now decides.
    assert written["severity"] == "error" and written["includeInDat"] is False
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    # The check failed and the run did not. Leaving the record out is what
    # the failure means, so there is nothing left for it to stop.
    assert check["status"] == "Failed" and check["findings"] == 1 and check["excluded"] == 1
    assert run["status"] == "Passed" and run["excluded"] == 1 and run["warnings"] == 0
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is not None

    records = dat_records(analyst, ctx)
    assert len(records) == 2
    assert not any("100025" in line for line in records)


# ----------------------------------------------------------- out of the .dat
def test_an_error_that_loads_its_records_anyway_still_stops_the_component(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The override, and the one finding that still fails a run.

    `includeInDat` on an error says "flag these and load them anyway". The
    file would then carry records the rule rejected and nothing further on
    would say so, so this is where a finding has to stop everything.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, include_in_dat=True)  # an error, overruled
    transformed(analyst, ctx, ROWS)

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert check_of(run, rule_id)["status"] == "Failed"
    assert run["status"] == "Failed" and run["excluded"] == 0
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is None


def test_an_error_that_cannot_name_its_records_is_refused_when_it_is_written(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Rejecting records needs the list of them, not the count, so the SQL
    has to return `line_number`. Said at the moment it can be fixed."""
    admin = login("admin")
    blind = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Counts them but cannot name them",
            "componentId": ctx.person,
            "sql": 'SELECT "PersonNumber" FROM "PersonName" WHERE "LegislationCode" = \'US\'',
        },
    )
    assert blind.status_code == 400
    assert "has to be able to name them" in blind.text
    # As a warning it keeps nothing out, so it has nothing to name.
    assert (
        admin.send(
            "POST",
            "/api/rules",
            {
                "name": "Counts them, and that is all it claims",
                "componentId": ctx.person,
                "sql": 'SELECT "PersonNumber" FROM "PersonName" WHERE "LegislationCode" = \'US\'',
                "severity": "warning",
            },
        ).status_code
        == 201
    )


def test_the_records_a_rule_rejects_are_left_out_of_the_file(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, severity="warning", include_in_dat=False)
    transformed(analyst, ctx, ROWS)

    # Before the validation the file holds every record: nothing has judged
    # them yet.
    assert len(dat_records(analyst, ctx)) == 3

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check = check_of(run, rule_id)
    assert check["findings"] == 1 and check["excluded"] == 1
    assert "left out of the .dat" in check["message"]
    assert run["excluded"] == 1

    records = dat_records(analyst, ctx)
    assert len(records) == 2
    assert not any("100025" in line for line in records)
    preview = analyst.get(f"{ctx.base}/components/{ctx.person}/dat").json()
    assert preview["totalRecords"] == 2 and preview["excluded"] == 1
    # The business object's file, which is what is pushed to the pod, is
    # covered in tests/test_dat_api.py, where a workspace whose mandatory
    # components can all be validated already exists.


def test_a_verdict_from_before_a_re_upload_excludes_nothing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The line numbers a run flagged belong to the rows it ran against.

    A new workbook has its own line 4, which no rule has judged, so the run
    that judged the old one must stop applying the moment the transform
    replaces the rows.
    """
    admin, analyst = login("admin"), login("user")
    library_rule(admin, ctx, severity="warning", include_in_dat=False)
    transformed(analyst, ctx, ROWS)
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert len(dat_records(analyst, ctx)) == 2

    # The same three records again, uploaded afresh. Nothing has validated
    # them, so nothing has rejected any of them either.
    transformed(analyst, ctx, ROWS)
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["validatedAt"] is None
    assert len(dat_records(analyst, ctx)) == 3
    preview = analyst.get(f"{ctx.base}/components/{ctx.person}/dat").json()
    assert preview["totalRecords"] == 3 and preview["excluded"] == 0


def test_a_rule_that_rejects_records_has_to_say_which(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Without line_number the run cannot tell the file which records to
    leave out, so the library refuses the rule rather than the run shipping
    records the rule rejected."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Rejects without naming",
            "componentId": ctx.person,
            "sql": 'SELECT "PersonNumber" FROM "PersonName" WHERE "LegislationCode" = \'US\'',
            "include_in_dat": False,
        },
    )
    assert refused.status_code == 400
    assert "line_number" in refused.json()["detail"]


def test_a_run_refuses_to_exclude_records_it_cannot_identify(
    engines: dict[str, Any],
) -> None:
    """The library refuses a rule like this, but only where it can read the
    query's output columns off the SQL. A query it cannot read that way - and
    one approved before a0024 - reaches the run, and the run has to refuse it
    rather than build a file that keeps records the rule rejected.
    """
    schema = person_schema()
    outcome = validation.execute(
        engines["app"],
        schema,
        validation.Staging(records=3, customer=staged_people()),
        [
            validation.RuleToRun(
                7,
                "Blank last name",
                'SELECT "LastName" FROM "PersonName" WHERE btrim("LastName") = \'\'',
                include_in_dat=False,
            )
        ],
        LIMITS,
        built_in=False,
    )
    check = outcome.checks[0]
    assert check.status is CheckStatus.error
    assert "has to be able to name them: return line_number" in check.message
    assert check.excluded == []
    assert outcome.status is RunStatus.failed  # nothing is shipped on a guess


def test_the_lines_a_rule_flags_come_back_whole_not_sampled(
    engines: dict[str, Any],
) -> None:
    """The sample is capped at the row cap; the records to leave out of the
    file are however many there are, so they are read in a second pass."""
    capped = sandbox.Limits(LIMITS.password, LIMITS.timeout_ms, 1)
    out = sandbox.run(
        engines["app"],
        [staged_people()],
        {"all": 'SELECT line_number FROM "PersonName"'},
        capped,
        lines={"all"},
    )
    assert len(out["all"].sample) == 1  # the evidence shown
    assert out["all"].lines == [2, 3, 4]  # the records to leave out
    assert out["all"].lines_capped is False

    # A query nobody asked that of is not run twice.
    plain = sandbox.run(
        engines["app"],
        [staged_people()],
        {"all": 'SELECT line_number FROM "PersonName"'},
        capped,
    )
    assert plain["all"].lines == []


def test_what_the_rule_said_when_it_ran_is_what_the_file_is_built_from(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A rule edited after a run does not change what that run decided.

    The .dat is built from the run's own record of which lines to leave out,
    so turning the setting off afterwards cannot put records back into a file
    that was reviewed without them - and cannot take them out of one that was
    reviewed with them either.
    """
    admin, analyst = login("admin"), login("user")
    rule_id = library_rule(admin, ctx, severity="warning", include_in_dat=False)
    transformed(analyst, ctx, ROWS)
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert len(dat_records(analyst, ctx)) == 2

    # The rule now says the records may load after all. Nothing has re-run.
    patched = admin.send("PATCH", f"/api/rules/{rule_id}", {"include_in_dat": True})
    assert patched.status_code == 200, patched.text
    assert patched.json()["includeInDat"] is True
    assert len(dat_records(analyst, ctx)) == 2  # the run still says otherwise

    # Running it again is what changes the file, and the rule is back to draft
    # because its SQL did not change but the library re-approves nothing: the
    # attachment stands, so the new verdict applies.
    rule = app_db.get(Rule, rule_id)
    assert rule is not None and rule.include_in_dat is True
    assert rule.severity is RuleSeverity.warning
    analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert len(dat_records(analyst, ctx)) == 3


def test_the_settings_survive_a_round_trip_through_the_library(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    rule_id = library_rule(
        admin,
        ctx,
        severity="warning",
        include_in_dat=False,
        reason="{PersonNumber} is loaded as {LegislationCode}",
    )
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["severity"] == "warning"
    assert out["includeInDat"] is False
    assert out["reason"] == "{PersonNumber} is loaded as {LegislationCode}"

    # Changing a setting alone leaves the approval alone: what runs is still
    # the SQL that was tested and approved.
    assert out["status"] == "approved"
    patched = admin.send("PATCH", f"/api/rules/{rule_id}", {"severity": "error"})
    assert patched.status_code == 200
    assert patched.json()["severity"] == "error" and patched.json()["status"] == "approved"

    # And a setting that no longer fits the SQL is refused on the way in.
    refused = admin.send("PATCH", f"/api/rules/{rule_id}", {"reason": "{Nickname}"})
    assert refused.status_code == 400


def test_only_an_administrator_changes_an_approved_rules_settings(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The three settings decide whether a load is stopped and whether records
    reach the pod, so on an approved rule they are an administrator's to
    change - the same gate the SQL has always been behind, and for the same
    reason: what was approved has to stay what runs.

    `_require_edit` is that gate, and it refuses before any field is read, so
    a settings-only PATCH cannot slip past it.
    """
    admin, author = login("admin"), login("user")
    created = author.send(
        "POST",
        "/api/rules",
        {
            "name": "Written by the analyst",
            "componentId": ctx.person,
            "sql": FLAG_US,
            "severity": "error",
        },
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]

    # Their own draft is theirs to set.
    mine = author.send("PATCH", f"/api/rules/{rule_id}", {"severity": "warning"})
    assert mine.status_code == 200 and mine.json()["severity"] == "warning"

    assert author.send("POST", f"/api/rules/{rule_id}/test").json()["ok"]
    assert admin.send("POST", f"/api/rules/{rule_id}/approve", {"note": ""}).status_code == 200

    # Approved, it is not - not the severity, not the exclusion, not the reason.
    for setting in ({"severity": "error"}, {"includeInDat": False}, {"reason": "{PersonNumber}"}):
        refused = author.send("PATCH", f"/api/rules/{rule_id}", setting)
        assert refused.status_code == 403, refused.text
        assert "only an administrator" in refused.json()["detail"]
    app_db.expire_all()
    rule = app_db.get(Rule, rule_id)
    assert rule is not None
    assert rule.severity is RuleSeverity.warning and rule.include_in_dat is True
    assert rule.reason == ""

    # The administrator may, and what they changed is in the audit trail.
    changed = admin.send("PATCH", f"/api/rules/{rule_id}", {"severity": "error"})
    assert changed.status_code == 200 and changed.json()["severity"] == "error"
    event = app_db.scalars(
        select(AuditEvent)
        .where(AuditEvent.entity == "rule", AuditEvent.action == "update")
        .order_by(AuditEvent.id.desc())
    ).first()
    assert event is not None and event.actor_name == "admin"
    assert event.before is not None and event.before["severity"] == "warning"
    assert event.after is not None and event.after["severity"] == "error"


def test_the_editor_is_told_which_columns_a_reason_may_name(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The table's columns, not the catalog's attribute names: it is the same
    word the SQL beside the reason has to use."""
    schema = login("admin").get(f"/api/rules/schema?componentId={ctx.person}").json()
    # The column and the attribute are one word now, so the editor offers
    # the name an analyst reads in the HDL template either way.
    assert "PersonNumber" in schema["attributes"]
    assert "person_number" not in schema["attributes"]
    # Bookkeeping columns are not offered: a reason is about the record's own
    # values, and the finding already names the line.
    assert "line_number" not in schema["attributes"]


@pytest.mark.parametrize("setting", ["severity", "include_in_dat"])
def test_a_common_rule_takes_the_settings_too(
    login: Callable[[str], Api], ctx: Ctx, setting: str
) -> None:
    """The built-in rules are the ones attached to most components, so being
    able to make one a warning matters more there than anywhere."""
    admin = login("admin")
    common = next(r for r in admin.get("/api/rules").json() if r["scope"] == "common")
    value = "warning" if setting == "severity" else False
    patched = admin.send("PATCH", f"/api/rules/{common['id']}", {setting: value})
    assert patched.status_code == 200, patched.text
    assert patched.json()[{"severity": "severity", "include_in_dat": "includeInDat"}[setting]] == (
        value
    )
    # Its SQL is generated per component and was not touched, so the approval
    # stands and workspaces keep running it.
    assert patched.json()["status"] == common["status"]
