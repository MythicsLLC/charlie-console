"""A report belongs to a module of the HDL Library.

The Report Library is one flat list shared by every pod, and the only thing
it could be narrowed by was the report's category. A customer running Core HR
and Absence sees both sets of reports together and has no way to say which is
which, because nothing on a report said where it belonged.

The module is the HDL Library's own, not a word typed on the report, so the
two cannot drift apart and a rename reaches both.
"""

from collections.abc import Callable
from typing import Any

from tests.conftest import Api


def module(admin: Api, name: str) -> int:
    """The named module of the HDL Library, seeded or made for this test."""
    for existing in admin.get("/api/catalog").json():
        if existing["name"] == name:
            found: int = existing["id"]
            return found
    made = admin.send("POST", "/api/catalog/modules", {"name": name})
    assert made.status_code == 201, made.text
    created: int = made.json()["id"]
    return created


def report(admin: Api, name: str, **changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": name,
        "catalogPath": f"/Custom/Charlie/{name}.xdo",
        "category": "lookup",
    }
    body.update(changes)
    made = admin.send("POST", "/api/reports", body)
    assert made.status_code == 201, made.text
    out: dict[str, Any] = made.json()
    return out


def test_a_report_is_filed_under_a_module_and_says_which(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    core_hr = module(admin, "Core HR")
    made = report(admin, "Legislations", moduleId=core_hr)
    assert made["moduleId"] == core_hr
    # The name travels with the id, so the library can show it without
    # fetching the catalog to do it.
    assert made["moduleName"] == "Core HR"


def test_a_report_without_a_module_says_that_rather_than_guessing(
    login: Callable[[str], Api],
) -> None:
    """Every report that already exists has one of these, and no module can be
    invented for it."""
    admin = login("admin")
    made = report(admin, "Legislations")
    assert made["moduleId"] is None
    assert made["moduleName"] == ""


def test_a_module_that_is_not_in_the_library_is_refused(login: Callable[[str], Api]) -> None:
    """And refused in words, not as a foreign key blowing up on commit."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/reports",
        {"name": "Legislations", "catalogPath": "/x.xdo", "category": "lookup", "moduleId": 9999},
    )
    assert refused.status_code == 400
    assert "not in the HDL Library" in refused.json()["detail"]


def test_a_report_can_be_moved_between_modules_and_out_of_one(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    core_hr, absence = module(admin, "Core HR"), module(admin, "Absence")
    made = report(admin, "Legislations", moduleId=core_hr)

    moved = admin.send("PATCH", f"/api/reports/{made['id']}", {"moduleId": absence})
    assert moved.status_code == 200, moved.text
    assert moved.json()["moduleName"] == "Absence"

    # Naming the field with null takes the module off; leaving it out does not.
    kept = admin.send("PATCH", f"/api/reports/{made['id']}", {"category": "validation"})
    assert kept.json()["moduleId"] == absence, "a patch that said nothing about it changed nothing"
    cleared = admin.send("PATCH", f"/api/reports/{made['id']}", {"moduleId": None})
    assert cleared.json()["moduleId"] is None and cleared.json()["moduleName"] == ""


def test_renaming_the_module_renames_it_on_every_report(login: Callable[[str], Api]) -> None:
    """Which is the whole reason this is the catalog's module and not a word
    typed on the report."""
    admin = login("admin")
    spare = module(admin, "Reporting only")
    made = report(admin, "Legislations", moduleId=spare)
    renamed = admin.send("PATCH", f"/api/catalog/modules/{spare}", {"name": "Reporting, renamed"})
    assert renamed.status_code == 200, renamed.text

    again = next(r for r in admin.get("/api/reports").json() if r["id"] == made["id"])
    assert again["moduleName"] == "Reporting, renamed"


def test_a_module_the_library_still_uses_cannot_be_deleted(login: Callable[[str], Api]) -> None:
    """The foreign key would refuse this anyway, as a 500 that says nothing.
    This says which reports are in the way."""
    admin = login("admin")
    # Its own module, empty of business objects: a seeded one would be
    # refused for having those, which is a different refusal.
    spare = module(admin, "Reporting only")
    report(admin, "Legislations", moduleId=spare)

    refused = admin.send("DELETE", f"/api/catalog/modules/{spare}")
    assert refused.status_code == 409, refused.text
    detail = refused.json()["detail"]
    assert "Legislations" in detail and "Report Library" in detail

    # Moved out of the way, it goes.
    made = next(r for r in admin.get("/api/reports").json() if r["name"] == "Legislations")
    admin.send("PATCH", f"/api/reports/{made['id']}", {"moduleId": None})
    assert admin.send("DELETE", f"/api/catalog/modules/{spare}").status_code == 204


def test_an_analyst_sees_the_module_too(login: Callable[[str], Api]) -> None:
    """An analyst reads the library; the module is part of reading it."""
    admin, analyst = login("admin"), login("user")
    core_hr = module(admin, "Core HR")
    report(admin, "Legislations", moduleId=core_hr)
    seen = next(r for r in analyst.get("/api/reports").json() if r["name"] == "Legislations")
    assert seen["moduleName"] == "Core HR"
