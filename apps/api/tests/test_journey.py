"""Phase 2 API: Customer Data, attributes, keys, transform, .dat, rules,
templates and pod transformation files. Uses real .xlsx files."""

import io
import zipfile
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.models import AuditEvent, CatalogComponent
from charlie.services import files, registry, staging, workbook
from tests.conftest import (
    PERSON_ROWS,
    Api,
    Ctx,
    state_of,
    upload,
    worker_workbook,
    xlsx,
)


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


# ------------------------------------------------------------ Customer Data
def test_upload_matches_sheets_to_components(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    response = upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "worker.xlsx",
    )
    assert response.status_code == 201, response.text
    journey = response.json()
    [book] = journey["workbooks"]
    assert book["fileName"] == "worker.xlsx"
    assert [s["name"] for s in book["sheets"]] == ["PersonName", "Assignment"]
    assert state_of(journey, ctx.person)["sheet"] == {
        "name": "PersonName",
        "rows": 2,
        "columns": PERSON_ROWS[0],
    }
    assert state_of(journey, ctx.relationship)["sheet"] is None  # no sheet for it

    # The same state is there for everyone, after a reload.
    again = login("admin").get(f"{ctx.base}/journey").json()
    assert state_of(again, ctx.person)["sheet"]["rows"] == 2

    download = analyst.get(f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook")
    assert download.status_code == 200 and download.content[:2] == b"PK"


@pytest.mark.parametrize(
    ("name", "data", "message"),
    [
        ("worker.xls", b"PK\x03\x04", "Upload an .xlsx workbook"),
        ("worker.xlsx", b"just text, not a workbook", "not an .xlsx workbook"),
        ("worker.xlsx", b"", "empty"),
    ],
)
def test_bad_workbooks_are_refused(
    login: Callable[[str], Api], ctx: Ctx, name: str, data: bytes, message: str
) -> None:
    response = upload(
        login("user"), f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", data, name
    )
    assert response.status_code == 400
    assert message in response.json()["detail"]


def test_zip_bombs_and_oversized_files_are_refused(
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    analyst = login("user")
    monkeypatch.setattr(workbook, "MAX_EXPANDED_BYTES", 1000)
    assert (
        "expands to more than"
        in upload(analyst, path, worker_workbook(), "w.xlsx").json()["detail"]
    )
    monkeypatch.setattr(workbook, "MAX_UPLOAD_BYTES", 100)
    assert upload(analyst, path, worker_workbook(), "w.xlsx").status_code == 413


def test_zip_that_is_not_a_workbook_is_refused() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("hello.txt", "hi")
    with pytest.raises(HTTPException):
        workbook.check_zip(buffer.getvalue())


def test_outsiders_cannot_reach_a_workspace(login: Callable[[str], Api], ctx: Ctx) -> None:
    priya = login("Priya")  # not a member of ACME UAT Migration
    assert priya.get(f"{ctx.base}/journey").status_code == 404
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(priya, path, worker_workbook(), "w.xlsx").status_code == 404
    assert login("acme.customer").get(f"{ctx.base}/journey").status_code == 403


def test_component_must_be_in_the_workspace(login: Callable[[str], Api], ctx: Ctx) -> None:
    catalog = login("admin").get("/api/catalog").json()
    goal = catalog[3]["businessObjects"][0]["components"][0]["id"]  # Talent, not in this workspace
    assert login("user").get(f"{ctx.base}/components/{goal}/attributes").status_code == 404


# --------------------------------------------------------------- attributes
def test_attributes_and_overrides(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin, analyst = login("admin"), login("user")
    attrs = analyst.get(f"{ctx.base}/components/{ctx.person}/attributes").json()
    names = [a["name"] for a in attrs]
    assert names[:3] == ["LegislationCode", "NameType", "PersonNumber"]
    # The seed excludes FirstName in this workspace.
    first = next(a for a in attrs if a["name"] == "FirstName")
    assert first["included"] is False and first["overridden"] is True

    path = f"{ctx.base}/components/{ctx.person}/attributes/{first['id']}"
    assert analyst.send("PATCH", path, {"field": "included", "value": True}).status_code == 403
    back = admin.send("PATCH", path, {"field": "included", "value": True}).json()
    restored = next(a for a in back if a["name"] == "FirstName")
    assert restored["included"] is True and restored["overridden"] is False  # back to default

    suffix = next(a for a in back if a["name"] == "Suffix")
    changed = admin.send(
        "PATCH",
        f"{ctx.base}/components/{ctx.person}/attributes/{suffix['id']}",
        {"field": "required", "value": True},
    ).json()
    assert next(a for a in changed if a["name"] == "Suffix")["required"] is True


# ---------------------------------------------------------- keys, transform
def test_transform_and_dat(login: Callable[[str], Api], ctx: Ctx, app_db: Session) -> None:
    analyst = login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    assert analyst.send("POST", f"{path}/transform").status_code == 409  # no workbook yet
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "w.xlsx",
    )

    keys = [
        {"key": "PersonNumber", "value": "P{PersonNumber}"},
        {"key": "METADATA", "value": "MERGE"},
    ]
    journey = analyst.send("PATCH", f"{path}/progress", {"sourceKeys": keys}).json()
    assert state_of(journey, ctx.person)["sourceKeys"] == keys

    result = analyst.send("POST", f"{path}/transform").json()
    assert result["rows"] == 2
    # FirstName is excluded in this workspace, so it isn't a column.
    assert result["headers"] == [
        "LegislationCode",
        "NameType",
        "PersonNumber",
        "EffectiveStartDate",
        "LastName",
        "Suffix",
        "MiddleNames",
        "KnownAs",
        "PreviousLastName",
    ]
    assert result["preview"][0][:5] == ["GB", "GLOBAL", "P100023", "2024-01-15", "Whitfield"]
    assert result["preview"][1][3] == "2024-02-01"

    download = analyst.get(f"{path}/transformed")
    sheet = load_workbook(io.BytesIO(download.content)).active
    assert sheet is not None and sheet["C2"].value == "P100023"

    preview = analyst.get(f"{path}/dat").json()
    assert preview["lines"][0].startswith("METADATA|PersonName|LegislationCode|NameType")
    assert preview["lines"][1].startswith("MERGE|PersonName|GB|GLOBAL|P100023|2024-01-15|Whitfield")
    assert preview["totalRecords"] == 2
    dat = analyst.get(f"{path}/dat/download")
    assert dat.headers["content-disposition"].endswith("PersonName.dat")
    assert dat.text.count("\nMERGE|") == 2

    state = state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)
    assert state["transformedRows"] == 2 and state["transformedBy"] == "user"
    events = app_db.scalars(select(AuditEvent.action).where(AuditEvent.entity == "component")).all()
    assert "transform" in events


def test_the_dat_takes_its_entity_and_action_from_the_source_keys(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "w.xlsx",
    )
    keys = [
        {"key": "METADATA", "value": "DELETE"},
        {"key": "PersonName", "value": "ContingentName"},
    ]
    analyst.send("PATCH", f"{path}/progress", {"sourceKeys": keys})
    assert analyst.send("POST", f"{path}/transform").json()["rows"] == 2

    preview = analyst.get(f"{path}/dat").json()
    assert preview["lines"][0].startswith("METADATA|ContingentName|LegislationCode")
    assert preview["lines"][1].startswith("DELETE|")
    dat = analyst.get(f"{path}/dat/download")
    assert dat.text.count("\nDELETE|") == 2
    assert "MERGE|" not in dat.text


def test_transform_reports_what_it_could_not_do(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    sheets = {"PersonName": [["Person Number", "Effective Start Date"], ["1", "someday"]]}
    upload(
        analyst, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", xlsx(sheets), "w.xlsx"
    )
    notes = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").json()["notes"]
    assert "Required attribute LegislationCode has no column in the sheet." in notes
    assert "1 value in EffectiveStartDate could not be read as a date." in notes


def test_transform_needs_a_matching_sheet(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "w.xlsx",
    )
    response = analyst.send("POST", f"{ctx.base}/components/{ctx.relationship}/transform")
    assert response.status_code == 409
    assert "no sheet named Work Relationship" in response.json()["detail"]


def test_new_workbook_or_keys_invalidate_the_transform(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    book = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    upload(analyst, book, worker_workbook(), "w.xlsx")
    analyst.send("POST", f"{path}/transform")
    analyst.send("PATCH", f"{path}/progress", {"datReviewed": True})
    reviewed = state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)
    assert reviewed["datReviewedBy"] == "user"

    upload(analyst, book, worker_workbook(), "w2.xlsx")
    state = state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)
    assert state["transformedAt"] is None and state["datReviewedAt"] is None
    assert analyst.get(f"{path}/dat").status_code == 409

    analyst.send("POST", f"{path}/transform")
    analyst.send(
        "PATCH",
        f"{path}/progress",
        {"sourceKeys": [{"key": "PersonNumber", "value": "{Iterator}"}]},
    )
    assert state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)["transformedAt"] is None


def test_attribute_review_is_recorded(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    path = f"{ctx.base}/components/{ctx.person}/progress"
    on = state_of(analyst.send("PATCH", path, {"attributesReviewed": True}).json(), ctx.person)
    assert on["attributesReviewedBy"] == "user" and on["attributesReviewedAt"]
    off = state_of(analyst.send("PATCH", path, {"attributesReviewed": False}).json(), ctx.person)
    assert off["attributesReviewedAt"] is None


# -------------------------------------------------------------------- rules
def test_attaching_rules(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin, analyst = login("admin"), login("user")
    path = f"{ctx.base}/components/{ctx.person}/rules"
    attached = {r["ruleId"] for r in analyst.get(path).json()}
    available = admin.get(f"{path}/available").json()
    assert available and not attached & set(available)

    rules = {r["id"]: r for r in admin.get("/api/rules").json()}
    for rule_id in available:
        rule = rules[rule_id]
        assert rule["status"] == "approved"
        assert rule["scope"] == "common" or rule["componentId"] == ctx.person

    assert analyst.send("POST", path, {"ruleIds": available[:1]}).status_code == 403
    after = admin.send("POST", path, {"ruleIds": available[:1]}).json()
    assert available[0] in {r["ruleId"] for r in after}
    assert admin.send("POST", path, {"ruleIds": available[:1]}).status_code == 400  # already on

    draft = next(r["id"] for r in rules.values() if r["status"] != "approved")
    assert admin.send("POST", path, {"ruleIds": [draft]}).status_code == 400

    toggled = admin.send("PATCH", f"{path}/{available[0]}", {"active": False}).json()
    assert next(r for r in toggled if r["ruleId"] == available[0])["active"] is False
    assert admin.send("DELETE", f"{path}/{available[0]}").status_code == 204
    assert admin.send("DELETE", f"{path}/{available[0]}").status_code == 404


def test_active_rule_counts_in_the_journey(login: Callable[[str], Api], ctx: Ctx) -> None:
    journey = login("user").get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["activeRules"] >= 1


# ---------------------------------------------------------------- templates
def dat_file(text: str) -> bytes:
    return text.encode("utf-8")


def test_template_upload_sets_attributes(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    path = f"/api/catalog/components/{ctx.person}"
    text = (
        "METADATA|PersonName|SourceSystemOwner|SourceSystemId|PersonNumber|LastName|EffectiveStartDate\n"
        "MERGE|HRC|1|100|Doe|2024/01/01\n\n"
        "METADATA|Worker|PersonNumber\nMERGE|100\n"
    )
    response = admin.client.put(
        f"{path}/template",
        files={"file": ("worker.dat", dat_file(text), "text/plain")},
        headers={"X-CSRF-Token": admin.csrf},
    )
    assert response.status_code == 200, response.text
    template = response.json()
    assert template["attributeCount"] == 5 and template["recordCount"] == 1
    assert template["added"] == ["SourceSystemOwner", "SourceSystemId"]
    assert "FirstName" in template["removed"]

    attrs = {a["name"]: a for a in admin.get(f"{path}/attributes").json()}
    assert list(attrs) == [
        "SourceSystemOwner",
        "SourceSystemId",
        "PersonNumber",
        "LastName",
        "EffectiveStartDate",
    ]
    assert attrs["SourceSystemId"]["key"] is True
    assert attrs["EffectiveStartDate"]["dataType"] == "DATE"
    # Existing attributes keep their settings. This is the catalog's own
    # record of the attribute, so it shows the text stored on it; the
    # workspace grid generates its wording from the type instead.
    assert attrs["EffectiveStartDate"]["transformation"].startswith("Format to ISO 8601")

    card = next(
        c
        for c in admin.get("/api/catalog").json()[0]["businessObjects"][0]["components"]
        if c["id"] == ctx.person
    )
    assert card["template"]["fileName"] == "worker.dat" and card["attributeCount"] == 5

    assert admin.send("DELETE", f"{path}/template").status_code == 204
    assert admin.send("DELETE", f"{path}/template").status_code == 404


def put_template(admin: Api, component_id: int, text: str) -> Any:
    return admin.client.put(
        f"/api/catalog/components/{component_id}/template",
        files={"file": ("worker.dat", dat_file(text), "text/plain")},
        headers={"X-CSRF-Token": admin.csrf},
    )


NARROWER = (
    "METADATA|PersonName|SourceSystemOwner|SourceSystemId|PersonNumber|LastName|DisplayName\n"
    "MERGE|HRC|1|100|Doe|Jane Doe\n"
)


def test_a_new_template_does_not_move_a_workspace_until_it_is_synced(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The library said what every workspace loaded, so replacing a template
    rewrote the shape of workspaces already transformed and validated against
    the old one, and told nobody. A workspace holds its own copy; this is the
    library moving and the workspace staying put."""
    admin, analyst = login("admin"), login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    before = {a["name"] for a in analyst.get(f"{path}/attributes").json()}
    assert {"LegislationCode", "MiddleNames"} <= before

    assert put_template(admin, ctx.person, NARROWER).status_code == 200

    # The library has moved. The workspace has not.
    assert {a["name"] for a in analyst.get(f"{path}/attributes").json()} == before
    drift = analyst.get(f"{path}/attributes/drift").json()
    assert "DisplayName" in drift["added"]
    assert {"LegislationCode", "MiddleNames"} <= set(drift["removed"])


def test_syncing_takes_the_library_and_keeps_what_the_workspace_decided(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin, analyst = login("admin"), login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    # A decision of this workspace's, on an attribute both templates carry.
    attrs = {a["name"]: a for a in analyst.get(f"{path}/attributes").json()}
    admin.send(
        "PATCH",
        f"{path}/attributes/{attrs['LastName']['id']}",
        {"field": "required", "value": True},
    )
    assert put_template(admin, ctx.person, NARROWER).status_code == 200

    synced = admin.send("POST", f"{path}/attributes/sync")
    assert synced.status_code == 200, synced.text
    out = synced.json()
    assert "DisplayName" in out["added"]
    assert "MiddleNames" in out["removed"]

    after = {a["name"]: a for a in out["attributes"]}
    # What the template added is here, and loaded.
    assert after["DisplayName"]["included"] is True
    # What it dropped is still here, not loaded, and says why: its column
    # holds whatever was staged in it.
    assert after["MiddleNames"]["removed"] is True
    assert after["MiddleNames"]["included"] is False
    assert after["MiddleNames"]["column"] == "middle_names"
    # And the decision this workspace made survived the sync.
    assert after["LastName"]["required"] is True
    # A removed attribute cannot be turned back on: the template is the one
    # that dropped it.
    refused = admin.send(
        "PATCH",
        f"{path}/attributes/{after['MiddleNames']['id']}",
        {"field": "included", "value": True},
    )
    assert refused.status_code == 409
    assert "no longer in the library" in refused.json()["detail"]
    # Nothing left to sync: the two say the same thing now.
    settled = analyst.get(f"{path}/attributes/drift").json()
    assert (settled["added"], settled["removed"], settled["retyped"]) == ([], [], [])


def test_a_sync_sends_the_component_back_through_transform(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The rows were staged under a shape the component no longer has. They
    stay where they are - a sync is not one of the two events that take the
    customer's records out - and they stop counting as a transform."""
    admin, analyst = login("admin"), login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["PersonNumber", "LastName"], ["100", "Doe"]]}),
        "w.xlsx",
    )
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    assert put_template(admin, ctx.person, NARROWER).status_code == 200

    out = admin.send("POST", f"{path}/attributes/sync").json()
    assert out["staleRows"] == 1

    app_db.expire_all()
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    # The rows are still in the table; nothing counts them as a transform.
    assert staging.count(app_db, ctx.workspace["id"], component) == 1
    assert staging.completeness(app_db, ctx.workspace["id"], component)
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").status_code == 409


def test_a_rule_records_when_it_was_last_tested_and_against_what(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The library said a rule was configured and not when anybody last ran
    it, or what it ran against - and those decide whether an approval means
    anything. A test against empty tables proves it compiles; a test against
    a workspace proves it on rows."""
    admin, analyst = login("admin"), login("user")
    created = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Legislation is US",
            "description": "",
            "componentId": ctx.person,
            "sql": "SELECT line_number FROM stg_person_name WHERE legislation_code = 'US'",
        },
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    assert created.json()["testedAt"] is None
    assert created.json()["testedWorkspaceName"] == ""

    # Against the empty tables its schema describes: tested, but against
    # nobody's data, and the library says so.
    assert admin.send("POST", f"/api/rules/{rule_id}/test").json()["ok"]
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["testedAt"] and out["testedBy"] == "admin"
    assert out["testedWorkspaceName"] == "" and out["testedWorkspaceId"] is None
    assert out["status"] == "configured"

    # Against a workspace's own rows: the workspace is named.
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["PersonNumber", "LastName"], ["100", "Doe"]]}),
        "w.xlsx",
    )
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    again = admin.send(
        "POST",
        f"/api/rules/{rule_id}/test",
        {"workspaceId": ctx.workspace["id"], "componentId": ctx.person},
    )
    assert again.status_code == 200, again.text
    out = next(r for r in admin.get("/api/rules").json() if r["id"] == rule_id)
    assert out["testedWorkspaceId"] == ctx.workspace["id"]
    assert out["testedWorkspaceName"] == ctx.workspace["name"]

    # Changing the SQL takes the stamp with the status: it was about a query
    # that is no longer here.
    changed = admin.send(
        "PATCH",
        f"/api/rules/{rule_id}",
        {"sql": "SELECT line_number FROM stg_person_name WHERE legislation_code = 'GB'"},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["status"] == "draft"
    assert changed.json()["testedAt"] is None
    assert changed.json()["testedWorkspaceName"] == ""


def test_syncing_a_component_in_step_with_the_library_changes_nothing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """Every component has a Sync button, whether or not the library has
    moved, so the usual answer is "nothing to do" - and it has to be an
    answer rather than a no-op that quietly reshapes the journey. A sync that
    finds nothing does not send the component back through Transform.
    """
    admin, analyst = login("admin"), login("user")
    path = f"{ctx.base}/components/{ctx.person}"
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["PersonNumber", "LastName"], ["100", "Doe"]]}),
        "w.xlsx",
    )
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    before = {a["name"]: a for a in analyst.get(f"{path}/attributes").json()}

    out = admin.send("POST", f"{path}/attributes/sync")
    assert out.status_code == 200, out.text
    said = out.json()
    assert (said["added"], said["removed"], said["retyped"]) == ([], [], [])
    assert said["staleRows"] == 0
    assert {a["name"]: a for a in said["attributes"]} == before

    # The transform still stands: a sync that changed nothing has not
    # changed the shape those rows were staged under.
    app_db.expire_all()
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    assert staging.completeness(app_db, ctx.workspace["id"], component) == ""
    assert state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)["transformedAt"]
    # And it is not in the audit trail: nothing happened.
    assert (
        app_db.scalars(select(AuditEvent).where(AuditEvent.action == "sync attributes")).all() == []
    )


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("hello world", "No METADATA line"),
        ("METADATA|Department|Name\nMERGE|x\n", "no METADATA block for PersonName"),
    ],
)
def test_bad_templates_are_refused(
    login: Callable[[str], Api], ctx: Ctx, text: str, message: str
) -> None:
    admin = login("admin")
    response = admin.client.put(
        f"/api/catalog/components/{ctx.person}/template",
        files={"file": ("t.dat", dat_file(text), "text/plain")},
        headers={"X-CSRF-Token": admin.csrf},
    )
    assert response.status_code == 400
    assert message in response.json()["detail"]


# ------------------------------------------------ pod transformation files
def test_pod_transformation_file(login: Callable[[str], Api]) -> None:
    admin, analyst = login("admin"), login("user")
    pod = admin.get("/api/pods").json()[0]
    path = f"/api/pods/{pod['id']}/transformation-file"
    body = {"file": ("map.csv", b"from,to\na,b\n", "text/csv")}
    assert (
        analyst.client.put(path, files=body, headers={"X-CSRF-Token": analyst.csrf}).status_code
        == 403
    )
    saved = admin.client.put(path, files=body, headers={"X-CSRF-Token": admin.csrf}).json()
    assert saved["transformationFile"]["fileName"] == "map.csv"
    assert saved["transformationFile"]["size"] == 12
    assert admin.get(path).content == b"from,to\na,b\n"
    cleared = admin.send("DELETE", path).json()
    assert cleared["transformationFile"] is None
    assert admin.get(path).status_code == 404


# -------------------------------------------------------------------- files
def test_file_keys_cannot_escape_the_folder(files_dir: Path) -> None:
    with pytest.raises(HTTPException):
        files.path_of("../outside.txt")
    stored = files.save_bytes(b"hi", "misc", ".txt")
    assert files.path_of(stored.key).read_bytes() == b"hi"
    assert files_dir in files.path_of(stored.key).parents
    files.delete(stored.key)
    assert not files.path_of(stored.key).exists()


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("../../etc/passwd", "passwd"),
        ('bad"name.xlsx', "badname.xlsx"),
        ("", "fallback.xlsx"),
        (None, "fallback.xlsx"),
    ],
)
def test_safe_names(given: str | None, expected: str) -> None:
    assert files.safe_name(given, "fallback.xlsx") == expected


# ------------------------------------------------- mapping a flexfield
def test_a_flexfield_is_filled_from_the_column_it_is_mapped_to(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The one attribute whose name the customer does not share.

    A golden template's attributes are Oracle's own names on both sides, so
    the transform finds them. A descriptive flexfield is the instance's name
    for a segment - and the customer's workbook calls the column whatever the
    customer calls it, so without a mapping the flexfield loads empty and
    nothing says why.
    """
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    # A segment the pod reports, as `pod_attributes` adds one: a flexfield in
    # a reserved slot, named the way the instance names it.
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        ctx.person,
        [registry.Wanted("PER_INFO_DFF_Cost_Centre", "VARCHAR", None, registry.POD)],
    )
    app_db.commit()

    # The customer calls it something else, and dates it their own way.
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx(
            {
                "PersonName": [
                    ["PersonNumber", "LastName", "Cost Centre"],
                    ["100", "Doe", "FINANCE-01"],
                ]
            }
        ),
        "w.xlsx",
    )

    path = f"{ctx.base}/components/{ctx.person}"
    flex = next(a for a in admin.get(f"{path}/attributes").json() if a["flexfield"])
    assert flex["name"] == "PER_INFO_DFF_Cost_Centre"
    assert (flex["sourceColumn"], flex["declaredType"]) == ("", "")

    saved = admin.send(
        "PUT",
        f"{path}/flexfields",
        {"flexfields": [{"attributeId": flex["id"], "sourceColumn": "Cost Centre"}]},
    )
    assert saved.status_code == 200, saved.text
    mapped = next(a for a in saved.json() if a["flexfield"])
    assert mapped["sourceColumn"] == "Cost Centre"

    # And the transform fills the slot from that column.
    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert "PER_INFO_DFF_Cost_Centre" in headers
    assert rows[0][headers.index("PER_INFO_DFF_Cost_Centre")] == "FINANCE-01"


def test_two_flexfields_cannot_be_filled_from_one_column(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The mistake the dialog is saved whole to catch."""
    admin = login("admin")
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        ctx.person,
        [
            registry.Wanted("Segment A", "VARCHAR", None, registry.POD),
            registry.Wanted("Segment B", "VARCHAR", None, registry.POD),
        ],
    )
    app_db.commit()

    path = f"{ctx.base}/components/{ctx.person}"
    flexes = [a for a in admin.get(f"{path}/attributes").json() if a["flexfield"]]
    assert len(flexes) == 2
    refused = admin.send(
        "PUT",
        f"{path}/flexfields",
        {
            "flexfields": [
                {"attributeId": flexes[0]["id"], "sourceColumn": "Cost Centre"},
                {"attributeId": flexes[1]["id"], "sourceColumn": "cost centre"},
            ]
        },
    )
    assert refused.status_code == 400
    assert "One column fills one flexfield" in refused.json()["detail"]


def test_a_flexfield_carries_the_type_its_values_mean(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A slot is text for every workspace, so the declared type is kept apart
    from the row's own - and it is the one the transform formats by, and the
    one the grid shows."""
    admin, analyst = login("admin"), login("user")
    component = app_db.get(CatalogComponent, ctx.person)
    assert component is not None
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        ctx.person,
        [registry.Wanted("PER_INFO_DFF_Joined", "VARCHAR", None, registry.POD)],
    )
    app_db.commit()
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["PersonNumber", "Joined on"], ["100", "15/01/2024"]]}),
        "w.xlsx",
    )

    path = f"{ctx.base}/components/{ctx.person}"
    flex = next(a for a in admin.get(f"{path}/attributes").json() if a["flexfield"])
    out = admin.send(
        "PUT",
        f"{path}/flexfields",
        {
            "flexfields": [
                {"attributeId": flex["id"], "sourceColumn": "Joined on", "declaredType": "DATE"}
            ]
        },
    )
    assert out.status_code == 200, out.text
    said = next(a for a in out.json() if a["flexfield"])
    assert said["declaredType"] == "DATE"
    # And the row still says what it is: a slot, which is text. The declared
    # type travels beside it, because a type in `dataType` would reach the
    # registry and cost the flexfield its slot on the next transform.
    assert said["dataType"] == "VARCHAR"

    assert analyst.send("POST", f"{path}/transform").status_code == 200
    app_db.expire_all()
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert rows[0][headers.index("PER_INFO_DFF_Joined")] == "2024-01-15"
    # The slot itself is still text, whatever this workspace reads into it:
    # the next workspace may read a number out of flex1.
    row = next(
        r
        for r in registry.live(app_db, ctx.workspace["id"], ctx.person)
        if r.name == "PER_INFO_DFF_Joined"
    )
    assert row.data_type == "VARCHAR" and row.declared_type == "DATE"
    assert row.column_name.startswith("flex")
