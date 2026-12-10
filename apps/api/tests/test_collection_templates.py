"""Data collection templates: one workbook per business object.

The page is the HDL Library's tree as far as the business object, and each
object holds one file. Everyone on staff downloads; only an administrator
adds, replaces or deletes - which is what these tests are about, because the
file itself is never read by anything here.
"""

from collections.abc import Callable
from typing import Any

from tests.conftest import Api, upload

WORKBOOK = b"PK\x03\x04 pretend this is a workbook"


def tree(api: Api) -> list[dict[str, Any]]:
    got = api.get("/api/collection-templates")
    assert got.status_code == 200, got.text
    return list(got.json())


def object_named(api: Api, name: str) -> dict[str, Any]:
    return next(bo for m in tree(api) for bo in m["businessObjects"] if bo["name"] == name)


def test_the_tree_is_the_catalogs_modules_and_objects_and_stops_there(
    login: Callable[[str], Api],
) -> None:
    """Read from the catalog, not kept again: the same modules and objects in
    the same order, with no components under them."""
    admin = login("admin")
    catalog = admin.get("/api/catalog").json()

    shown = tree(admin)

    assert [m["name"] for m in shown] == [m["name"] for m in catalog]
    for module, same in zip(shown, catalog, strict=True):
        assert [b["name"] for b in module["businessObjects"]] == [
            b["name"] for b in same["businessObjects"]
        ]
        pairs = zip(module["businessObjects"], same["businessObjects"], strict=True)
        for bo, from_catalog in pairs:
            # What the workbook has to cover, and nothing about the
            # components themselves: they are sheets in it, not files.
            assert bo["componentCount"] == len(from_catalog["components"])
            assert "components" not in bo
    assert all(bo["template"] is None for m in shown for bo in m["businessObjects"])


def test_an_administrator_adds_a_template_and_a_consultant_downloads_it(
    login: Callable[[str], Api],
) -> None:
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")

    saved = upload(admin, f"/api/collection-templates/{worker['id']}", WORKBOOK, "Worker.xlsx")
    assert saved.status_code == 200, saved.text
    template = saved.json()["template"]
    assert template["fileName"] == "Worker.xlsx"
    assert template["size"] == len(WORKBOOK)
    assert template["uploadedBy"] == "admin"

    # The library says so to everyone on staff, and the file comes back byte
    # for byte under the name it arrived with.
    assert object_named(consultant, "Worker")["template"]["fileName"] == "Worker.xlsx"
    got = consultant.get(f"/api/collection-templates/{worker['id']}/file")
    assert got.status_code == 200
    assert got.content == WORKBOOK
    assert "Worker.xlsx" in got.headers["content-disposition"]


def test_a_consultant_may_not_add_replace_or_delete_one(login: Callable[[str], Api]) -> None:
    """Reading is the point of keeping it; changing it is the library's own
    rule, as in every other library."""
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")

    refused = upload(
        consultant, f"/api/collection-templates/{worker['id']}", WORKBOOK, "Worker.xlsx"
    )
    assert refused.status_code == 403
    assert consultant.send("DELETE", f"/api/collection-templates/{worker['id']}").status_code == 403
    assert object_named(admin, "Worker")["template"] is None


def test_replacing_leaves_one_template_and_the_newest_file(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    worker = object_named(admin, "Worker")
    upload(admin, f"/api/collection-templates/{worker['id']}", WORKBOOK, "Worker.xlsx")

    again = b"PK\x03\x04 the second edition"
    replaced = upload(admin, f"/api/collection-templates/{worker['id']}", again, "Worker v2.xlsx")
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["template"]["fileName"] == "Worker v2.xlsx"
    assert admin.get(f"/api/collection-templates/{worker['id']}/file").content == again

    # The trail says what went and what came, so "which workbook did we send
    # in March" has an answer.
    events = admin.get("/api/audit/events?entity=catalog_business_object").json()
    actions = [e["action"] for e in events]
    assert actions.count("upload collection template") == 1
    assert actions.count("replace collection template") == 1


def test_deleting_leaves_the_object_waiting_for_another(login: Callable[[str], Api]) -> None:
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")
    upload(admin, f"/api/collection-templates/{worker['id']}", WORKBOOK, "Worker.xlsx")

    gone = admin.send("DELETE", f"/api/collection-templates/{worker['id']}")
    assert gone.status_code == 200, gone.text
    # The object stays, with nothing against it: not the workbook is not the
    # same as not collected.
    assert gone.json()["name"] == "Worker" and gone.json()["template"] is None
    assert object_named(admin, "Worker")["template"] is None
    assert consultant.get(f"/api/collection-templates/{worker['id']}/file").status_code == 404
    assert admin.send("DELETE", f"/api/collection-templates/{worker['id']}").status_code == 404


def test_whatever_the_team_collects_in_is_taken(login: Callable[[str], Api]) -> None:
    """Nothing reads the contents, so a team whose template is a .csv or a
    Word form is not wrong about their own template."""
    admin = login("admin")
    department = object_named(admin, "Organization")

    saved = upload(
        admin, f"/api/collection-templates/{department['id']}", b"Name,Code\n", "Organization.csv"
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["template"]["fileName"] == "Organization.csv"


def test_an_object_the_catalog_does_not_have_is_not_found(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    assert upload(admin, "/api/collection-templates/9999", WORKBOOK, "x.xlsx").status_code == 404
    assert admin.get("/api/collection-templates/9999/file").status_code == 404
