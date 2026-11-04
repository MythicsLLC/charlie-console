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
    book = xlsx({"PersonName": PERSON_ROWS, "Assignment": [["AssignmentNumber"], ["E1"]]})
    path = f"{space.base}/business-objects/{space.worker}/workbook"
    assert upload(api, path, book, "worker.xlsx").status_code == 201
    assert api.send("POST", f"{space.base}/components/{space.person}/transform").status_code == 200
    run = api.send("POST", f"{space.base}/components/{space.person}/validate")
    assert run.status_code == 201 and run.json()["status"] == "Passed", run.text


def rejecting_rule(api: Api, space: Space, person_number: str) -> int:
    """An approved rule, attached to this workspace, that flags one record and
    keeps it out of the file (a0024). A warning, so the run still passes and
    there is a file to look at."""
    created = api.send(
        "POST",
        "/api/rules",
        {
            "name": f"Not {person_number}",
            "componentId": space.person,
            "sql": (
                'SELECT line_number, "PersonNumber"\n'
                f'FROM "PersonName"\nWHERE "PersonNumber" = \'{person_number}\''
            ),
            "severity": "warning",
            "includeInDat": False,
        },
    )
    assert created.status_code == 201, created.text
    rule_id = created.json()["id"]
    assert api.send("POST", f"/api/rules/{rule_id}/test").json()["ok"]
    assert api.send("POST", f"/api/rules/{rule_id}/approve", {"note": ""}).status_code == 200
    attached = api.send(
        "POST", f"{space.base}/components/{space.person}/rules", {"ruleIds": [rule_id]}
    )
    assert attached.status_code == 201, attached.text
    return rule_id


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
    assert refused.json()["detail"] == (
        "Validate the mandatory components first: Assignment. "
        "A component this load does not carry can be left out of the file instead."
    )


def test_nothing_validated_is_refused(login: Callable[[str], Api], space: Space) -> None:
    refused = login("user").send("POST", space.dat)
    assert refused.status_code == 409
    # PersonName is mandatory, so that is what it asks for first.
    assert refused.json()["detail"] == (
        "Validate the mandatory components first: PersonName. "
        "A component this load does not carry can be left out of the file instead."
    )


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


def test_the_records_a_rule_rejects_are_not_in_the_file(
    login: Callable[[str], Api], space: Space
) -> None:
    """A rule that keeps its failures out of the .dat changes what the pod is
    given, record by record: the file holds the records that passed and the
    entry says how many it left out."""
    admin, analyst = login("admin"), login("user")
    rejecting_rule(admin, space, "100024")
    validated(analyst, space)

    generated = analyst.send("POST", space.dat)
    assert generated.status_code == 201, generated.text
    row = generated.json()
    person = next(c for c in row["components"] if c["name"] == "PersonName")
    assert person["rows"] == 1 and person["excluded"] == 1
    assert row["records"] == 1

    download = analyst.client.get(f"{space.dat}/{row['id']}/download")
    assert "100023" in download.text and "100024" not in download.text


def test_a_component_whose_every_record_was_rejected_is_left_out_of_the_file(
    login: Callable[[str], Api], space: Space
) -> None:
    """The file goes without it rather than carrying an empty block.

    A METADATA line with no records under it is not a load: HDL is handed a
    component to do nothing about, and whoever reads the file sees one that
    looks included. It is recorded as left out, with the reason.

    Assignment is the one emptied here, and nothing contrived does it: the
    sheet carries one row that the built-in HDL checks flag, and a check
    that flags a record now rejects it (a0029).
    """
    analyst = login("user")
    validated(analyst, space)  # PersonName: two records, both clean
    assert (
        analyst.send("POST", f"{space.base}/components/{space.assignment}/transform").status_code
        == 200
    )
    run = analyst.send("POST", f"{space.base}/components/{space.assignment}/validate")
    assert run.status_code == 201, run.text
    assert run.json()["status"] == "Passed" and run.json()["excluded"] == 1

    generated = analyst.send("POST", space.dat)
    assert generated.status_code == 201, generated.text
    row = generated.json()
    assert [c["name"] for c in row["components"]] == ["PersonName"]
    assert row["records"] == 2
    left = next(c for c in row["skipped"] if c["name"] == "Assignment")
    assert left["reason"] == "every record was rejected"

    got = analyst.client.get(f"{space.dat}/{row['id']}/download")
    assert b"Assignment" not in got.content


def test_a_file_with_every_record_rejected_is_refused(
    login: Callable[[str], Api], space: Space
) -> None:
    """A .dat built from nothing is not a load, and an empty one quietly
    accepted is worse: it pushes clean and changes nothing in the pod.

    PersonName is the only validated component here, so rejecting both of
    its records leaves the file with no component to write. The 409 names
    the step that says which rule did it.
    """
    admin, analyst = login("admin"), login("user")
    rejecting_rule(admin, space, "100023")
    rejecting_rule(admin, space, "100024")
    validated(analyst, space)

    refused = analyst.send("POST", space.dat)
    assert refused.status_code == 409, refused.text
    assert "Every record of Worker was rejected" in refused.text
    assert "Validate step" in refused.text


def chosen(api: Api, space: Space) -> list[int]:
    """The components of Worker this workspace includes in its output."""
    journey = api.get(f"{space.base}/journey").json()
    return [c["componentId"] for c in journey["components"] if c["included"]]


def test_a_business_object_chooses_which_components_go_into_its_file(
    login: Callable[[str], Api], space: Space
) -> None:
    """A component the customer has nothing for yet should not have to be
    removed from the workspace, which would throw its work away."""
    analyst = login("user")
    validated(analyst, space)
    assert sorted(chosen(analyst, space)) == sorted([space.person, space.assignment])

    # Assignment out, PersonName in.
    put = analyst.send(
        "PUT",
        f"{space.base}/business-objects/{space.worker}/components",
        {"componentIds": [space.person]},
    )
    assert put.status_code == 200, put.text
    assert chosen(analyst, space) == [space.person]

    dat = analyst.send("POST", space.dat)
    assert dat.status_code == 201, dat.text
    assert [c["name"] for c in dat.json()["components"]] == ["PersonName"]
    # Recorded as left out, not as unvalidated: it was not waiting on anyone.
    assert dat.json()["skipped"] == [
        {"id": space.assignment, "name": "Assignment", "reason": "left out of this file"}
    ]


def test_a_component_left_out_is_not_asked_to_be_validated(
    login: Callable[[str], Api], space: Space, app_db: Session
) -> None:
    """It is not in the file, so whether it has been validated is not a
    question the file has to wait on."""
    analyst = login("user")
    validated(analyst, space)
    assignment = app_db.get(CatalogComponent, space.assignment)
    assert assignment is not None
    assignment.mandatory = True
    app_db.commit()
    assert analyst.send("POST", space.dat).status_code == 409  # waiting on Assignment

    analyst.send(
        "PUT",
        f"{space.base}/business-objects/{space.worker}/components",
        {"componentIds": [space.person]},
    )
    assert analyst.send("POST", space.dat).status_code == 201


def test_a_file_with_nothing_in_it_is_refused(login: Callable[[str], Api], space: Space) -> None:
    analyst = login("user")
    validated(analyst, space)
    analyst.send(
        "PUT", f"{space.base}/business-objects/{space.worker}/components", {"componentIds": []}
    )
    refused = analyst.send("POST", space.dat)
    assert refused.status_code == 409
    assert "Choose at least one" in refused.json()["detail"]


def test_a_component_of_another_business_object_cannot_be_chosen_here(
    login: Callable[[str], Api], space: Space
) -> None:
    analyst = login("user")
    refused = analyst.send(
        "PUT",
        f"{space.base}/business-objects/{space.worker}/components",
        {"componentIds": [space.person, 99_999]},
    )
    assert refused.status_code == 400
    assert "not in Worker" in refused.json()["detail"]


def test_only_members_choose_what_goes_in(login: Callable[[str], Api], space: Space) -> None:
    outsider = login("Priya")
    sent = outsider.send(
        "PUT",
        f"{space.base}/business-objects/{space.worker}/components",
        {"componentIds": [space.person]},
    )
    assert sent.status_code == 404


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
