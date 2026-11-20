"""Rules as a file: what leaves this console, and what it takes to come back.

A library of checks is work. Until a rule could be exported, that work
existed in exactly one database: it could not be reviewed in a pull request,
kept in Git beside the code it validates, or carried to the next project
without somebody retyping four hundred queries.

What these check is the two claims the file rests on.

**It travels by name.** A component is id 42 here and something else at the
other end, so nothing in the file is an id: the reach is the module, the
business object and the component the catalog calls them, looked up again on
the way in. A name this catalog does not have is a rule refused at the door,
with the missing name said out loud - not a rule quietly refiled onto
whatever happened to be numbered 42.

**It does not carry standing.** Configured means a test passed here;
approved means somebody here read it against the components here. An
imported rule arrives as a draft authored by whoever imported it, however
proudly the file says otherwise, and its SQL, its reason and its bind
variables are checked on the way in exactly as the editor's are.
"""

import json
from collections.abc import Callable
from typing import Any

from charlie.services import rule_bundle
from tests.conftest import Api, Ctx
from tests.test_rule_verdicts import FLAG_US

JSON = "application/json"


def rule(admin: Api, ctx: Ctx, **settings: Any) -> dict[str, Any]:
    """A component rule in the library, as created."""
    body = {
        "name": settings.pop("name", "Legislation is US"),
        "description": settings.pop("description", "Flags records loaded against the wrong one"),
        "componentId": ctx.person,
        "sql": settings.pop("sql", FLAG_US),
        **settings,
    }
    created = admin.send("POST", "/api/rules", body)
    assert created.status_code == 201, created.text
    out: dict[str, Any] = created.json()
    return out


def export(api: Api, *ids: int) -> Any:
    return api.get("/api/rules/export?" + "&".join(f"ids={i}" for i in ids))


def exported(api: Api, *ids: int) -> dict[str, Any]:
    response = export(api, *ids)
    assert response.status_code == 200, response.text
    out: dict[str, Any] = json.loads(response.text)
    return out


def preview(api: Api, bundle: dict[str, Any], name: str = "rules.json") -> Any:
    return api.client.request(
        "POST",
        "/api/rules/import/preview",
        files={"file": (name, json.dumps(bundle).encode("utf-8"), JSON)},
        headers={"X-CSRF-Token": api.csrf},
    )


def planned(api: Api, bundle: dict[str, Any]) -> list[dict[str, Any]]:
    response = preview(api, bundle)
    assert response.status_code == 200, response.text
    rules: list[dict[str, Any]] = response.json()["rules"]
    return rules


def bring_in(api: Api, items: list[dict[str, Any]]) -> dict[str, Any]:
    """Import the rules of these planned items, as the dialog does: what was
    ticked goes back as the rules themselves."""
    response = api.send("POST", "/api/rules/import", {"rules": [item["rule"] for item in items]})
    assert response.status_code == 200, response.text
    out: dict[str, Any] = response.json()
    return out


# ------------------------------------------------------- what the file holds
def test_a_rule_travels_as_names_and_never_as_ids(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The reach is the catalog's own words, and no id of ours is in the file.

    This is the whole of what makes the file portable: the console at the
    other end has its own numbering, and a rule that carried ours would read
    whichever table happened to answer to it.
    """
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])

    assert bundle["format"] == rule_bundle.FORMAT
    assert bundle["exportedBy"] == "admin"
    (carried,) = bundle["rules"]
    assert carried["name"] == "Legislation is US"
    assert carried["scope"] == "component"
    assert (carried["module"], carried["businessObject"], carried["component"]) == (
        "Core HR",
        "Worker",
        "PersonName",
    )
    assert carried["sql"] == FLAG_US
    # Nothing in it is a number of ours.
    text = json.dumps(bundle)
    assert "componentId" not in text
    assert str(made["id"]) not in json.dumps(bundle["rules"])


def test_the_file_says_where_a_rule_stood_without_that_being_read_back(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Author and status are written for whoever opens the file in an editor.

    They are the first thing a reviewer wants ("whose rule was this, and was
    it live?") and the last thing an import may believe.
    """
    admin = login("admin")
    made = rule(admin, ctx)
    assert admin.send("POST", f"/api/rules/{made['id']}/test").json()["ok"]
    assert admin.send("POST", f"/api/rules/{made['id']}/approve", {"note": ""}).status_code == 200

    (carried,) = exported(admin, made["id"])["rules"]
    assert (carried["author"], carried["status"]) == ("admin", "approved")


def test_a_built_in_rule_has_no_text_to_export(login: Callable[[str], Api], ctx: Ctx) -> None:
    """Its SQL is generated per component from that component's own shape, so
    there is nothing of it in a file. Every console has them already."""
    admin = login("admin")
    common = [r for r in admin.get("/api/rules").json() if r["scope"] == "common"]
    assert common, "the seed has built-in rules"
    refused = export(admin, common[0]["id"])
    assert refused.status_code == 409
    assert "built in" in refused.json()["detail"]


def test_a_rule_that_is_not_here_is_refused_rather_than_left_out(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A file missing the rule somebody ticked is worse than no file."""
    admin = login("admin")
    made = rule(admin, ctx)
    refused = export(admin, made["id"], 9_999)
    assert refused.status_code == 404
    assert "9999" in refused.json()["detail"]


def test_several_rules_leave_in_the_library_s_own_order(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    first = rule(admin, ctx, name="A rule")
    second = rule(admin, ctx, name="B rule")
    bundle = exported(admin, second["id"], first["id"])
    assert [r["name"] for r in bundle["rules"]] == ["A rule", "B rule"]


def test_the_download_is_named_for_what_it_holds(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    made = rule(admin, ctx)
    response = export(admin, made["id"])
    assert response.status_code == 200
    said = response.headers["content-disposition"]
    assert "charlie-rules-1-" in said
    # Both spellings of it. A browser handed neither falls back to the last
    # part of the URL and calls the file `export`, with whatever extension it
    # guesses - which is the one way a rule file arrives unopenable.
    assert said.startswith("attachment; ")
    assert 'filename="charlie-rules-1-' in said
    assert "filename*=UTF-8''charlie-rules-1-" in said
    assert response.headers["content-type"].startswith("application/json")


# -------------------------------------------------------------- coming back
def test_a_rule_can_be_exported_and_imported_again(login: Callable[[str], Api], ctx: Ctx) -> None:
    """The round trip, end to end: the query, the reach and the settings come
    back, and the rule arrives as a draft of whoever imported it."""
    admin = login("admin")
    made = rule(
        admin,
        ctx,
        name="Legislation is US",
        severity="warning",
        reason="{PersonNumber} is loaded against {LegislationCode}",
    )
    assert admin.send("POST", f"/api/rules/{made['id']}/test").json()["ok"]
    assert admin.send("POST", f"/api/rules/{made['id']}/approve", {"note": ""}).status_code == 200
    bundle = exported(admin, made["id"])
    # Deleted here, so the import has the name to itself: this is the rule
    # arriving in a console that does not have it.
    assert admin.send("DELETE", f"/api/rules/{made['id']}").status_code == 204

    items = planned(admin, bundle)
    assert [item["verdict"] for item in items] == ["new"]
    assert items[0]["reach"] == "Core HR / Worker / PersonName"

    out = bring_in(admin, items)
    assert out["skipped"] == []
    (landed,) = out["created"]
    assert landed["name"] == "Legislation is US"
    assert landed["sql"] == FLAG_US
    assert landed["componentId"] == ctx.person
    assert landed["severity"] == "warning"
    assert landed["reason"] == "{PersonNumber} is loaded against {LegislationCode}"
    # Approved where it came from; a draft here, because nobody here has read
    # it yet and no test here has passed.
    assert landed["status"] == "draft"
    assert landed["authorName"] == "admin"
    assert landed["testedAt"] is None


def test_an_approved_rule_arrives_as_a_draft_for_whoever_imported_it(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Not the author named in the file: the person who brought it in is the
    one who answers for it here, and that is who may edit it."""
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])
    bundle["rules"][0]["name"] = "Legislation is US, from elsewhere"
    bundle["rules"][0]["status"] = "approved"
    bundle["rules"][0]["author"] = "someone.else"

    (landed,) = bring_in(login("user"), planned(login("user"), bundle))["created"]
    assert landed["status"] == "draft"
    assert landed["authorName"] == "user"
    assert landed["reviewedBy"] == ""


def test_bind_variables_come_with_the_rule(login: Callable[[str], Api], ctx: Ctx) -> None:
    """A rule's variables are part of what it is: the names its SQL reads and
    the values it was configured with. Without them the query would not even
    parse at the other end."""
    admin = login("admin")
    made = rule(
        admin,
        ctx,
        name="Flagged legislations",
        sql=(
            'SELECT line_number, "PersonNumber", "LegislationCode"\n'
            'FROM "PersonName"\nWHERE "LegislationCode" IN ({Flagged})'
        ),
        binds=[
            {
                "name": "Flagged",
                "description": "The legislations this customer loads nothing under",
                "kind": "list",
                "value": "US",
            }
        ],
    )
    bundle = exported(admin, made["id"])
    assert bundle["rules"][0]["binds"] == [
        {
            "name": "Flagged",
            "description": "The legislations this customer loads nothing under",
            "kind": "list",
            "value": "US",
        }
    ]
    assert admin.send("DELETE", f"/api/rules/{made['id']}").status_code == 204

    (landed,) = bring_in(admin, planned(admin, bundle))["created"]
    assert landed["binds"][0]["name"] == "Flagged"
    assert landed["binds"][0]["value"] == "US"
    # And it is a rule like any other: it tests here.
    assert admin.send("POST", f"/api/rules/{landed['id']}/test").json()["ok"]


def test_importing_the_same_file_twice_does_nothing_the_second_time(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Same name, same query, same reach: the library already holds this rule,
    and an import that quietly doubled it would be unreadable by the third
    time somebody re-sent the file."""
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])

    items = planned(admin, bundle)
    assert items[0]["verdict"] == "duplicate"
    assert "already in the library" in items[0]["note"]

    out = bring_in(admin, items)
    assert out["created"] == []
    assert out["skipped"][0]["name"] == "Legislation is US"
    assert len([r for r in admin.get("/api/rules").json() if r["name"] == "Legislation is US"]) == 1


def test_the_same_query_under_other_policy_is_a_different_rule(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A duplicate is the file coming back unchanged - all of it, the reason
    and the severity included.

    Change what the findings mean and it is another rule, so it comes in
    marked rather than swallowed: an import creates rules, it does not edit
    them, and a severity somebody typed into a file is not permission to
    rewrite an approved rule here.
    """
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])
    assert bundle["rules"][0]["severity"] == "error"
    bundle["rules"][0]["severity"] = "warning"

    item = planned(admin, bundle)[0]
    assert item["verdict"] == "renamed"
    assert item["name"] == "Legislation is US (imported)"
    # And the one already here is untouched by the trip.
    held = next(r for r in admin.get("/api/rules").json() if r["id"] == made["id"])
    assert held["severity"] == "error"


def test_a_taken_name_over_a_different_rule_comes_in_marked(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Two rules with one name between them is not refused anywhere - nothing
    keys on the name - but a library read down its names cannot afford it. So
    the incoming one is marked, and which is which stays visible."""
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])
    # The same name over a different query: a different rule.
    bundle["rules"][0]["sql"] = FLAG_US.replace("'US'", "'GB'")

    items = planned(admin, bundle)
    assert items[0]["verdict"] == "renamed"
    assert items[0]["name"] == "Legislation is US (imported)"

    (landed,) = bring_in(admin, items)["created"]
    assert landed["name"] == "Legislation is US (imported)"
    # And again: a second trip does not collide with the first copy.
    assert planned(admin, bundle)[0]["name"] == "Legislation is US (imported 2)"


def test_two_rules_of_one_file_sharing_a_name_are_two_rules(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The name is checked against the library as it will be once the rule
    before it has landed, not as it was when the file was opened."""
    admin = login("admin")
    made = rule(admin, ctx, name="Legislation is US")
    bundle = exported(admin, made["id"])
    other = dict(bundle["rules"][0], sql=FLAG_US.replace("'US'", "'GB'"))
    bundle["rules"] = [other, dict(other, sql=FLAG_US.replace("'US'", "'FR'"))]

    names = [item["name"] for item in planned(admin, bundle)]
    assert names == ["Legislation is US (imported)", "Legislation is US (imported 2)"]


# ------------------------------------------- what cannot be imported, and why
def test_a_rule_written_for_something_this_catalog_lacks_is_refused_by_name(
    login: Callable[[str], Any], ctx: Ctx
) -> None:
    """The one thing a file cannot promise. Said with the missing name in it,
    because that is what somebody has to go and look for."""
    admin = login("admin")
    made = rule(admin, ctx)
    bundle = exported(admin, made["id"])
    bundle["rules"][0]["component"] = "PersonAddress"

    item = planned(admin, bundle)[0]
    assert item["verdict"] == "unknown"
    assert "PersonAddress" in item["note"]

    out = bring_in(admin, [item])
    assert out["created"] == []
    assert "PersonAddress" in out["skipped"][0]["reason"]


def test_a_query_this_schema_refuses_is_refused_here_too(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """An import is the editor's own checks run over somebody else's text.

    The same `_require_sql` a saved rule goes through: a table this
    component's schema does not have is refused at the door rather than
    discovered in a validation run three weeks later. What it does not do is
    run the query - that is what testing the rule here is for, which an
    imported draft has to pass before anybody can approve it.
    """
    admin = login("admin")
    made = rule(admin, ctx)
    bundle = exported(admin, made["id"])
    bundle["rules"][0]["sql"] = 'SELECT line_number FROM "SomebodyElsesTable"'

    item = planned(admin, bundle)[0]
    assert item["verdict"] == "invalid"
    assert "SomebodyElsesTable" in item["note"]
    # Its reach is known, so the dialog can still say what it was written for.
    assert item["reach"] == "Core HR / Worker / PersonName"
    assert bring_in(admin, [item])["created"] == []


def test_a_reason_naming_a_column_the_component_lacks_is_refused(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    made = rule(admin, ctx)
    bundle = exported(admin, made["id"])
    bundle["rules"][0]["reason"] = "{Nonsense} is wrong"

    item = planned(admin, bundle)[0]
    assert item["verdict"] == "invalid"
    assert "Nonsense" in item["note"]


def test_what_can_be_imported_is_imported_whatever_sits_beside_it(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Refusing eleven good rules over the twelfth is not a kindness. Each
    one is answered for on its own, and what was left is said by name."""
    admin = login("admin")
    made = rule(admin, ctx)
    bundle = exported(admin, made["id"])
    good = dict(bundle["rules"][0], name="A good one")
    bad = dict(bundle["rules"][0], name="A lost one", component="PersonAddress")
    bundle["rules"] = [bad, good]

    out = bring_in(admin, planned(admin, bundle))
    assert [r["name"] for r in out["created"]] == ["A good one"]
    assert [s["name"] for s in out["skipped"]] == ["A lost one"]


# ------------------------------------------------------- files that are not
def test_a_file_that_is_not_json_says_so(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    response = admin.client.request(
        "POST",
        "/api/rules/import/preview",
        files={"file": ("rules.json", b"not json at all", JSON)},
        headers={"X-CSRF-Token": admin.csrf},
    )
    assert response.status_code == 400
    assert "not JSON" in response.json()["detail"]


def test_a_file_from_a_format_this_console_does_not_read_is_refused(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Refused by name rather than half-read: a bundle written by a later
    console may mean something else by the same words."""
    admin = login("admin")
    response = preview(admin, {"format": "charlie.rules/9", "rules": []})
    assert response.status_code == 400
    assert rule_bundle.FORMAT in response.json()["detail"]


def test_an_empty_bundle_says_there_is_nothing_in_it(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    response = preview(admin, {"format": rule_bundle.FORMAT, "rules": []})
    assert response.status_code == 400
    assert "no rules" in response.json()["detail"]


def test_something_that_is_not_a_rule_is_named_rather_than_shrugged_at(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    admin = login("admin")
    response = preview(
        admin, {"format": rule_bundle.FORMAT, "rules": [{"description": "no name at all"}]}
    )
    assert response.status_code == 400
    assert "name" in response.json()["detail"]


# ------------------------------------------------------------- the free name
def test_a_free_name_keeps_within_what_the_library_will_store() -> None:
    """200 characters is all a name may be, and the mark is the part that has
    to survive the cut: it is what says the rule came from somewhere else."""
    long = "x" * 200
    taken = {long.casefold()}
    free = rule_bundle.free_name(long, taken)
    assert len(free) <= 200
    assert free.endswith("(imported)")


def test_a_name_nothing_has_taken_is_left_alone() -> None:
    assert rule_bundle.free_name("Legislation is US", set()) == "Legislation is US"
