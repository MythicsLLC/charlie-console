"""Phase 4.2 API: generate, keep and download the business-object .dat."""

import hashlib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.models import AuditEvent, CatalogComponent
from tests.conftest import Api
from tests.test_journey import PERSON_ROWS, upload, xlsx


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


@dataclass
class Space:
    base: str
    worker: int
    person: int
    assignment: int

    @property
    def dat(self) -> str:
        return f"{self.base}/business-objects/{self.worker}/dat"


@pytest.fixture
def space(login: Callable[[str], Api], app_db: Session) -> Space:
    """A workspace with PersonName (mandatory) and Assignment (made optional),
    and `user` as a member."""
    admin = login("admin")
    worker = admin.get("/api/catalog").json()[0]["businessObjects"][0]
    comps = {c["name"]: c["id"] for c in worker["components"]}
    users = {u["username"]: u["id"] for u in admin.get("/api/users").json()}
    created = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "DAT test",
            "podId": admin.get("/api/pods").json()[0]["id"],
            "componentIds": [comps["PersonName"], comps["Assignment"]],
            "memberIds": [users["user"]],
        },
    )
    assert created.status_code == 201, created.text
    assignment = app_db.get(CatalogComponent, comps["Assignment"])
    assert assignment is not None
    assignment.mandatory = False
    app_db.commit()
    return Space(
        f"/api/workspaces/{created.json()['id']}",
        worker["id"],
        comps["PersonName"],
        comps["Assignment"],
    )


def validated(api: Api, space: Space) -> None:
    book = xlsx({"PersonName": PERSON_ROWS, "Assignment": [["Assignment Number"], ["E1"]]})
    path = f"{space.base}/business-objects/{space.worker}/workbook"
    assert upload(api, path, book, "worker.xlsx").status_code == 201
    assert api.send("POST", f"{space.base}/components/{space.person}/transform").status_code == 200
    run = api.send("POST", f"{space.base}/components/{space.person}/validate")
    assert run.status_code == 201 and run.json()["status"] == "Passed", run.text


# -------------------------------------------------------------------- tests
def test_generate_then_download_the_same_bytes(
    login: Callable[[str], Api], space: Space, app_db: Session
) -> None:
    analyst = login("user")
    validated(analyst, space)
    made = analyst.send("POST", space.dat)
    assert made.status_code == 201, made.text
    dat = made.json()
    assert dat["fileName"] == "Worker.dat"
    assert [c["name"] for c in dat["components"]] == ["PersonName"]
    assert dat["records"] == len(PERSON_ROWS) - 1
    assert dat["skipped"] == [
        {"id": space.assignment, "name": "Assignment", "reason": "not validated"}
    ]
    assert dat["createdBy"] == "user" and dat["outOfDate"] is False

    got = analyst.client.get(f"{space.dat}/{dat['id']}/download")
    assert got.status_code == 200
    assert hashlib.sha256(got.content).hexdigest() == dat["sha256"]
    assert got.headers["etag"] == f'"{dat["sha256"]}"'
    assert 'filename="Worker.dat"' in got.headers["content-disposition"]
    assert got.content.startswith(b"METADATA|PersonName|")
    assert dat["size"] == len(got.content)

    latest = analyst.get(space.dat).json()
    assert latest["id"] == dat["id"]
    audit = app_db.scalars(select(AuditEvent).where(AuditEvent.action == "generate dat")).all()
    assert audit and audit[-1].after is not None and audit[-1].after["sha256"] == dat["sha256"]


def test_a_mandatory_component_must_be_validated(
    login: Callable[[str], Api], space: Space, app_db: Session
) -> None:
    analyst = login("user")
    validated(analyst, space)
    assignment = app_db.get(CatalogComponent, space.assignment)
    assert assignment is not None
    assignment.mandatory = True
    app_db.commit()
    refused = analyst.send("POST", space.dat)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "Validate the mandatory components first: Assignment"


def test_nothing_validated_is_refused(login: Callable[[str], Api], space: Space) -> None:
    refused = login("user").send("POST", space.dat)
    assert refused.status_code == 409
    # PersonName is mandatory, so that is what it asks for first.
    assert refused.json()["detail"] == "Validate the mandatory components first: PersonName"


def test_no_file_yet_is_an_empty_answer_not_an_error(
    login: Callable[[str], Api], space: Space
) -> None:
    """Every business-object screen asks; "none yet" is normal, not a 404."""
    answer = login("user").get(space.dat)
    assert answer.status_code == 200
    assert answer.json() is None


def test_retransforming_makes_the_file_out_of_date(
    login: Callable[[str], Api], space: Space
) -> None:
    analyst = login("user")
    validated(analyst, space)
    analyst.send("POST", space.dat)
    analyst.send("POST", f"{space.base}/components/{space.person}/transform")
    latest = analyst.get(space.dat).json()
    assert latest["outOfDate"] is True and latest["staleComponents"] == ["PersonName"]


def test_each_generate_is_kept(login: Callable[[str], Api], space: Space) -> None:
    analyst = login("user")
    validated(analyst, space)
    first = analyst.send("POST", space.dat).json()
    validated(analyst, space)  # validated again: the first file is now out of date
    second = analyst.send("POST", space.dat).json()
    assert second["id"] != first["id"]
    assert analyst.get(space.dat).json()["id"] == second["id"]
    old = analyst.client.get(f"{space.dat}/{first['id']}/download")
    assert hashlib.sha256(old.content).hexdigest() == first["sha256"]


def test_only_members_see_or_make_files(login: Callable[[str], Api], space: Space) -> None:
    validated(login("user"), space)
    outsider = login("john.doe")
    assert outsider.send("POST", space.dat).status_code == 404
    assert outsider.get(space.dat).status_code == 404


def test_a_file_from_another_business_object_is_not_served(
    login: Callable[[str], Api], space: Space
) -> None:
    analyst = login("user")
    validated(analyst, space)
    dat: dict[str, Any] = analyst.send("POST", space.dat).json()
    elsewhere = space.dat.replace(f"/business-objects/{space.worker}/", "/business-objects/999999/")
    assert analyst.client.get(f"{elsewhere}/{dat['id']}/download").status_code == 404


def test_the_generated_dat_uses_each_components_chosen_entity_and_action(
    login: Callable[[str], Api], space: Space
) -> None:
    analyst = login("user")
    keys = [
        {"key": "METADATA", "value": "DELETE"},
        {"key": "PersonName", "value": "ContingentName"},
    ]
    analyst.send("PATCH", f"{space.base}/components/{space.person}/progress", {"sourceKeys": keys})
    validated(analyst, space)
    dat: dict[str, Any] = analyst.send("POST", space.dat).json()

    got = analyst.client.get(f"{space.dat}/{dat['id']}/download")
    assert got.content.startswith(b"METADATA|ContingentName|")
    assert b"DELETE|" in got.content and b"MERGE|" not in got.content
