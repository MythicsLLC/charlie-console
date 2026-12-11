"""Data collection templates: the console's business objects, and one
workbook per object on it.

It is the catalog's own list of business objects, with the workbook as a
column on it (a0050) - so the thing most worth holding down here is that
the two pages stay standalone on one shared row. A rename reaches both,
because it is one object; what each page draws does not, because neither
reads the other's side. And a business object the HDL Library holds
components for is not deleted from here, where what would go with it cannot
be seen.

Everyone on staff downloads a workbook; only an administrator shapes the
tree or changes a file.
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


def module_named(api: Api, name: str) -> dict[str, Any]:
    return next(m for m in tree(api) if m["name"] == name)


def template_path(bo: dict[str, Any]) -> str:
    return f"/api/collection-templates/business-objects/{bo['id']}/template"


def test_the_tree_is_the_catalogs_objects_and_stops_at_the_object(
    login: Callable[[str], Api],
) -> None:
    """The same modules and objects in the same order, with no components
    under them - the page stops where a workbook stops. Not a copy of the
    catalog: the same rows, read for what this page draws."""
    admin = login("admin")
    catalog = admin.get("/api/catalog").json()

    shown = tree(admin)

    assert [m["name"] for m in shown] == [m["name"] for m in catalog]
    for module, same in zip(shown, catalog, strict=True):
        assert [b["name"] for b in module["businessObjects"]] == [
            b["name"] for b in same["businessObjects"]
        ]
        assert all("components" not in bo for bo in module["businessObjects"])
    assert all(bo["template"] is None for m in shown for bo in m["businessObjects"])


def test_it_is_one_list_of_objects_seen_from_two_pages(login: Callable[[str], Api]) -> None:
    """One row, two pages. A rename reaches both because it is the same
    business object; an object added here is addable because it is the same
    list. What does not cross is what each page draws."""
    admin = login("admin")
    worker = object_named(admin, "Worker")
    from_catalog = next(bo for m in admin.get("/api/catalog").json() for bo in m["businessObjects"])
    assert from_catalog["id"] == worker["id"]

    renamed = admin.send(
        "PATCH", f"/api/catalog/business-objects/{from_catalog['id']}", {"name": "Renamed HDL"}
    )
    assert renamed.status_code == 200, renamed.text
    # Same id, new name: this page is looking at that object, not a copy.
    assert object_named(admin, "Renamed HDL")["id"] == worker["id"]
    assert not any(bo["name"] == "Worker" for m in tree(admin) for bo in m["businessObjects"])

    core_hr = module_named(admin, "Core HR")
    added = admin.send(
        "POST",
        f"/api/collection-templates/modules/{core_hr['id']}/business-objects",
        {"name": "Joiners and leavers"},
    )
    assert added.status_code == 201, added.text
    assert "Joiners and leavers" in [bo["name"] for m in tree(admin) for bo in m["businessObjects"]]
    # It is the console's one list, so the Library has it too - with nothing
    # under it, which is the Library's to add if anybody ever loads it.
    from_hdl = next(
        bo
        for m in admin.get("/api/catalog").json()
        for bo in m["businessObjects"]
        if bo["name"] == "Joiners and leavers"
    )
    assert from_hdl["components"] == []
    # And this page still says nothing about components, on any object.
    assert all("components" not in bo for m in tree(admin) for bo in m["businessObjects"])


def test_an_administrator_shapes_the_tree(login: Callable[[str], Api]) -> None:
    admin = login("admin")

    made = admin.send("POST", "/api/collection-templates/modules", {"name": "Recruiting"})
    assert made.status_code == 201, made.text
    recruiting = next(m for m in made.json() if m["name"] == "Recruiting")

    admin.send(
        "POST",
        f"/api/collection-templates/modules/{recruiting['id']}/business-objects",
        {"name": "Candidate"},
    )
    candidate = object_named(admin, "Candidate")
    renamed = admin.send(
        "PATCH",
        f"/api/collection-templates/business-objects/{candidate['id']}",
        {"name": "Candidates"},
    )
    assert renamed.status_code == 200, renamed.text
    assert object_named(admin, "Candidates")["id"] == candidate["id"]

    # A module is not a way to clear out what is under it.
    busy = admin.send("DELETE", f"/api/collection-templates/modules/{recruiting['id']}")
    assert busy.status_code == 409
    assert "Candidates" in busy.json()["detail"]

    assert (
        admin.send(
            "DELETE", f"/api/collection-templates/business-objects/{candidate['id']}"
        ).status_code
        == 204
    )
    assert (
        admin.send("DELETE", f"/api/collection-templates/modules/{recruiting['id']}").status_code
        == 204
    )
    assert not any(m["name"] == "Recruiting" for m in tree(admin))


def test_an_object_moves_to_another_module_with_its_workbook(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    worker = object_named(admin, "Worker")
    upload(admin, template_path(worker), WORKBOOK, "Worker.xlsx")
    payroll = module_named(admin, "Payroll")

    moved = admin.send(
        "PATCH",
        f"/api/collection-templates/business-objects/{worker['id']}",
        {"name": "Worker", "moduleId": payroll["id"]},
    )
    assert moved.status_code == 200, moved.text

    landed = next(
        bo for bo in module_named(admin, "Payroll")["businessObjects"] if bo["id"] == worker["id"]
    )
    assert landed["template"]["fileName"] == "Worker.xlsx"
    assert admin.get(f"{template_path(worker)}/file").content == WORKBOOK


def test_two_objects_in_one_module_may_not_share_a_name(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core_hr = module_named(admin, "Core HR")
    clash = admin.send(
        "POST",
        f"/api/collection-templates/modules/{core_hr['id']}/business-objects",
        {"name": "Worker"},
    )
    assert clash.status_code == 409
    assert "already has Worker" in clash.json()["detail"]


def test_an_administrator_adds_a_template_and_a_consultant_downloads_it(
    login: Callable[[str], Api],
) -> None:
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")

    saved = upload(admin, template_path(worker), WORKBOOK, "Worker.xlsx")
    assert saved.status_code == 200, saved.text
    template = object_named(admin, "Worker")["template"]
    assert template["fileName"] == "Worker.xlsx"
    assert template["size"] == len(WORKBOOK)
    assert template["uploadedBy"] == "admin"

    # The library says so to everyone on staff, and the file comes back byte
    # for byte under the name it arrived with.
    assert object_named(consultant, "Worker")["template"]["fileName"] == "Worker.xlsx"
    got = consultant.get(f"{template_path(worker)}/file")
    assert got.status_code == 200
    assert got.content == WORKBOOK
    assert "Worker.xlsx" in got.headers["content-disposition"]


def test_a_consultant_may_not_change_the_tree_or_the_files(login: Callable[[str], Api]) -> None:
    """Reading is the point of keeping it; changing it is the library's own
    rule, as in every other library."""
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")
    core_hr = module_named(admin, "Core HR")

    assert upload(consultant, template_path(worker), WORKBOOK, "Worker.xlsx").status_code == 403
    assert consultant.send("DELETE", template_path(worker)).status_code == 403
    assert (
        consultant.send("POST", "/api/collection-templates/modules", {"name": "Mine"}).status_code
        == 403
    )
    assert (
        consultant.send(
            "POST",
            f"/api/collection-templates/modules/{core_hr['id']}/business-objects",
            {"name": "Mine"},
        ).status_code
        == 403
    )
    assert (
        consultant.send(
            "DELETE", f"/api/collection-templates/business-objects/{worker['id']}"
        ).status_code
        == 403
    )
    assert object_named(admin, "Worker")["template"] is None


def test_replacing_leaves_one_template_and_the_newest_file(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    worker = object_named(admin, "Worker")
    upload(admin, template_path(worker), WORKBOOK, "Worker.xlsx")

    again = b"PK\x03\x04 the second edition"
    replaced = upload(admin, template_path(worker), again, "Worker v2.xlsx")
    assert replaced.status_code == 200, replaced.text
    assert object_named(admin, "Worker")["template"]["fileName"] == "Worker v2.xlsx"
    assert admin.get(f"{template_path(worker)}/file").content == again

    # The trail says what went and what came, so "which workbook did we send
    # in March" has an answer.
    events = admin.get("/api/audit/events?entity=catalog_business_object").json()
    actions = [e["action"] for e in events]
    assert actions.count("upload collection template") == 1
    assert actions.count("replace collection template") == 1


def test_deleting_the_template_leaves_the_object_waiting_for_another(
    login: Callable[[str], Api],
) -> None:
    admin, consultant = login("admin"), login("user")
    worker = object_named(admin, "Worker")
    upload(admin, template_path(worker), WORKBOOK, "Worker.xlsx")

    gone = admin.send("DELETE", template_path(worker))
    assert gone.status_code == 204, gone.text
    # The object stays, with nothing against it: not the workbook is not the
    # same as not collected.
    assert object_named(admin, "Worker")["template"] is None
    assert consultant.get(f"{template_path(worker)}/file").status_code == 404
    assert admin.send("DELETE", template_path(worker)).status_code == 404


def test_an_object_the_library_loads_is_not_deleted_from_here(
    login: Callable[[str], Api],
) -> None:
    """One row means deleting it here would take the HDL components,
    workspace links and rules hanging off it - none of which this page can
    show you before you agree. The Library deletes it; here you delete the
    workbook and leave the object standing."""
    admin = login("admin")
    worker = object_named(admin, "Worker")
    upload(admin, template_path(worker), WORKBOOK, "Worker.xlsx")

    refused = admin.send("DELETE", f"/api/collection-templates/business-objects/{worker['id']}")
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert "HDL" in detail and "data collection template" in detail
    # Nothing moved: the object is there and the workbook still downloads.
    assert object_named(admin, "Worker")["template"]["fileName"] == "Worker.xlsx"
    assert admin.get(f"{template_path(worker)}/file").content == WORKBOOK

    # The workbook alone goes, and the object waits for another.
    assert admin.send("DELETE", template_path(worker)).status_code == 204
    assert object_named(admin, "Worker")["template"] is None


def test_deleting_the_object_takes_its_workbook_with_it(login: Callable[[str], Api]) -> None:
    """The one place a template goes without anybody saying "delete
    template": the object is not being collected any more.

    An object added for collection, which the Library holds nothing for -
    the only kind this page deletes.
    """
    admin = login("admin")
    core_hr = module_named(admin, "Core HR")
    admin.send(
        "POST",
        f"/api/collection-templates/modules/{core_hr['id']}/business-objects",
        {"name": "Joiners and leavers"},
    )
    joiners = object_named(admin, "Joiners and leavers")
    upload(admin, template_path(joiners), WORKBOOK, "Joiners.xlsx")

    gone = admin.send("DELETE", f"/api/collection-templates/business-objects/{joiners['id']}")
    assert gone.status_code == 204, gone.text
    assert not any(
        bo["name"] == "Joiners and leavers" for m in tree(admin) for bo in m["businessObjects"]
    )
    assert admin.get(f"{template_path(joiners)}/file").status_code == 404
    # Off the one list, so off the Library's tree as well.
    assert not any(
        bo["name"] == "Joiners and leavers"
        for m in admin.get("/api/catalog").json()
        for bo in m["businessObjects"]
    )


def test_whatever_the_team_collects_in_is_taken(login: Callable[[str], Api]) -> None:
    """Nothing reads the contents, so a team whose template is a .csv or a
    Word form is not wrong about their own template."""
    admin = login("admin")
    department = object_named(admin, "Organization")

    saved = upload(admin, template_path(department), b"Name,Code\n", "Organization.csv")
    assert saved.status_code == 200, saved.text
    assert object_named(admin, "Organization")["template"]["fileName"] == "Organization.csv"


def test_an_object_the_tree_does_not_have_is_not_found(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    missing = "/api/collection-templates/business-objects/9999/template"
    assert upload(admin, missing, WORKBOOK, "x.xlsx").status_code == 404
    assert admin.get(f"{missing}/file").status_code == 404
    assert (
        admin.send(
            "POST", "/api/collection-templates/modules/9999/business-objects", {"name": "x"}
        ).status_code
        == 404
    )
