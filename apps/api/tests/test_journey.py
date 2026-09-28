"""Phase 2 API: Customer Data, attributes, keys, transform, .dat, rules,
templates and pod transformation files. Uses real .xlsx files."""

import io
import zipfile
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from openpyxl import Workbook, load_workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.models import AuditEvent
from charlie.services import files, workbook
from tests.conftest import Api

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


def xlsx(sheets: dict[str, list[list[Any]]]) -> bytes:
    book = Workbook()
    book.remove(book.active)  # type: ignore[arg-type]
    for name, rows in sheets.items():
        ws = book.create_sheet(name)
        for row in rows:
            ws.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


PERSON_ROWS = [
    [
        "Person Number",
        "Last Name",
        "First Name",
        "Effective Start Date",
        "Legislation Code",
        "Name Type",
    ],
    ["100023", "Whitfield", "Marta", datetime(2024, 1, 15), "GB", "GLOBAL"],
    ["100024", "Ndiaye", "Ibrahim", "2024/02/01", "GB", "GLOBAL"],
]


def worker_workbook() -> bytes:
    return xlsx({"PersonName": PERSON_ROWS, "Assignment": [["Assignment Number"], ["E100023"]]})


class Ctx:
    """The ACME UAT Migration workspace and ids inside it."""

    def __init__(self, admin: Api) -> None:
        self.workspace = admin.get("/api/workspaces").json()[0]
        catalog = admin.get("/api/catalog").json()
        self.worker = catalog[0]["businessObjects"][0]
        comps = {c["name"]: c for c in self.worker["components"]}
        self.person = comps["PersonName"]["id"]
        self.assignment = comps["Assignment"]["id"]
        self.relationship = comps["Work Relationship"]["id"]
        self.base = f"/api/workspaces/{self.workspace['id']}"


@pytest.fixture
def ctx(login: Callable[[str], Api]) -> Ctx:
    return Ctx(login("admin"))


def upload(api: Api, path: str, data: bytes, name: str) -> Any:
    return api.client.request(
        "POST" if path.endswith("workbook") else "PUT",
        path,
        files={"file": (name, data, XLSX)},
        headers={"X-CSRF-Token": api.csrf},
    )


def state_of(journey: dict[str, Any], component_id: int) -> dict[str, Any]:
    return next(c for c in journey["components"] if c["componentId"] == component_id)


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
    assert preview["lines"][1].startswith("MERGE|GB|GLOBAL|P100023|2024-01-15|Whitfield")
    assert preview["totalRecords"] == 2
    dat = analyst.get(f"{path}/dat/download")
    assert dat.headers["content-disposition"].endswith("PersonName.dat")
    assert dat.text.count("\nMERGE|") == 2

    state = state_of(analyst.get(f"{ctx.base}/journey").json(), ctx.person)
    assert state["transformedRows"] == 2 and state["transformedBy"] == "user"
    events = app_db.scalars(select(AuditEvent.action).where(AuditEvent.entity == "component")).all()
    assert "transform" in events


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
    # Existing attributes keep their settings.
    assert attrs["EffectiveStartDate"]["transformation"].startswith("Format to ISO 8601")

    card = next(
        c
        for c in admin.get("/api/catalog").json()[0]["businessObjects"][0]["components"]
        if c["id"] == ctx.person
    )
    assert card["template"]["fileName"] == "worker.dat" and card["attributeCount"] == 5

    assert admin.send("DELETE", f"{path}/template").status_code == 204
    assert admin.send("DELETE", f"{path}/template").status_code == 404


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
