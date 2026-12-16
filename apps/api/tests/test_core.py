"""Phase 1 API: pods, catalog, workspaces, users, rules, overview.

Runs against the mockup's seed data (charlie.seed), so the scenarios are the
ones the mockup demonstrates: admin, the analyst `user` (member of workspaces
1 and 2, may load from ACME-UAT) and the customer `acme.customer`.
"""

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import AuditEvent, AuthSession, Workspace
from charlie.routers import pods as pods_router
from charlie.seed import seed_core
from tests.conftest import SEED, Api


def names(rows: list[dict[str, Any]]) -> list[str]:
    return [r["name"] for r in rows]


# ---------------------------------------------------------------- seeding
def test_seed_core_is_idempotent(seeded: None, app_db: Session, identity_db: Session) -> None:
    assert not seed_core(app_db, identity_db, SEED)


# ------------------------------------------------------------------- roles
@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/overview"),
        ("POST", "/api/pods"),
        ("GET", "/api/users"),
        ("POST", "/api/workspaces"),
        ("POST", "/api/catalog/modules"),
        ("POST", "/api/rules/1/approve"),
    ],
)
def test_analyst_is_refused_admin_routes(
    login: Callable[[str], Api], method: str, path: str
) -> None:
    assert login("user").send(method, path, {}).status_code == 403


@pytest.mark.parametrize(
    "path", ["/api/pods", "/api/workspaces", "/api/catalog", "/api/rules", "/api/overview"]
)
def test_customer_is_refused_staff_routes(login: Callable[[str], Api], path: str) -> None:
    assert login("acme.customer").get(path).status_code == 403


# -------------------------------------------------------------------- pods
def test_admin_sees_every_pod_with_usage(login: Callable[[str], Api]) -> None:
    pods = login("admin").get("/api/pods").json()
    assert len(pods) == len(SEED["pods"])
    acme_uat = next(p for p in pods if p["name"] == "ACME-UAT")
    assert acme_uat["workspaceCount"] == 1
    assert acme_uat["env"] == "UAT"


def test_analyst_sees_only_pods_behind_their_workspaces_and_load_pods(
    login: Callable[[str], Api],
) -> None:
    pods = login("user").get("/api/pods").json()
    assert sorted(names(pods)) == ["ACME-PROD", "ACME-UAT"]
    # Only the pod they were granted is loadable; the other sits behind a workspace.
    assert {p["name"]: p["canLoad"] for p in pods} == {"ACME-PROD": False, "ACME-UAT": True}


def test_pod_lifecycle(login: Callable[[str], Api], app_db: Session) -> None:
    admin = login("admin")
    created = admin.send(
        "POST", "/api/pods", {"name": " wayne-uat ", "customer": "Wayne", "env": "UAT"}
    )
    assert created.status_code == 201
    pod = created.json()
    assert pod["name"] == "WAYNE-UAT"
    assert pod["status"] == "Not tested"
    assert (
        admin.send("POST", "/api/pods", {"name": "WAYNE-UAT", "customer": "x"}).status_code == 409
    )
    assert (
        admin.send("POST", "/api/pods", {"name": "bad name!", "customer": "x"}).status_code == 422
    )

    patched = admin.send("PATCH", f"/api/pods/{pod['id']}", {"serviceAccount": "SVC_HDL"})
    assert patched.json()["serviceAccount"] == "SVC_HDL"
    assert admin.send("DELETE", f"/api/pods/{pod['id']}").status_code == 204
    actions = [
        e.action for e in app_db.scalars(select(AuditEvent).where(AuditEvent.entity == "pod"))
    ]
    assert actions == ["create", "update", "delete"]


def test_pod_in_use_cannot_be_deleted(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    acme_uat = next(p for p in admin.get("/api/pods").json() if p["name"] == "ACME-UAT")
    response = admin.send("DELETE", f"/api/pods/{acme_uat['id']}")
    assert response.status_code == 409
    assert "ACME UAT Migration" in response.json()["detail"]


def test_pod_test_records_what_the_handshake_found(
    login: Callable[[str], Api], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The handshake itself is covered in test_oracle_client; this is the wiring."""
    from charlie.models import PodStatus
    from charlie.oracle.client import Handshake

    admin = login("admin")
    pod = next(p for p in admin.get("/api/pods").json() if p["secretSet"] and p["serviceAccount"])
    for status, detail in [
        (PodStatus.connected, "HDL REST answered in 9 ms"),
        (PodStatus.rejected, "The pod rejected the service account's password"),
    ]:
        found = Handshake(status, detail)
        monkeypatch.setattr(pods_router, "handshake_pod", lambda p, pw, found=found: found)
        result = admin.send("POST", f"/api/pods/{pod['id']}/test").json()
        assert (result["status"], result["checkDetail"]) == (status.value, detail)
        assert result["checkedAt"]


# ----------------------------------------------------------------- catalog
def test_catalog_tree_with_usage(login: Callable[[str], Api]) -> None:
    tree = login("user").get("/api/catalog").json()
    assert names(tree) == list(SEED["catalogLibrary"])
    worker = tree[0]["businessObjects"][0]
    assert worker["name"] == "Worker"
    person = worker["components"][0]
    assert person["name"] == "PersonName"
    assert person["workspaceCount"] == 2
    assert person["ruleCount"] == 3


def test_catalog_editing(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    module = admin.send("POST", "/api/catalog/modules", {"name": "Benefits"}).json()
    assert admin.send("POST", "/api/catalog/modules", {"name": "Benefits"}).status_code == 409
    tree = admin.send(
        "POST", f"/api/catalog/modules/{module['id']}/business-objects", {"name": "Enrollment"}
    ).json()
    bo = next(m for m in tree if m["id"] == module["id"])["businessObjects"][0]
    tree = admin.send(
        "POST", f"/api/catalog/business-objects/{bo['id']}/components", {"name": "Election"}
    ).json()
    tree = admin.send(
        "POST",
        f"/api/catalog/business-objects/{bo['id']}/components",
        {"name": "Dependent", "mandatory": True},
    ).json()
    comps = next(m for m in tree if m["id"] == module["id"])["businessObjects"][0]["components"]
    # A new component is optional unless the caller asks for mandatory.
    assert [(c["name"], c["mandatory"]) for c in comps] == [
        ("Election", False),
        ("Dependent", True),
    ]

    # Reorder, rename, and the delete guards.
    ids = [comps[1]["id"], comps[0]["id"]]
    tree = admin.send(
        "PUT", f"/api/catalog/business-objects/{bo['id']}/components/order", {"ids": ids}
    ).json()
    comps = next(m for m in tree if m["id"] == module["id"])["businessObjects"][0]["components"]
    assert [c["name"] for c in comps] == ["Dependent", "Election"]
    bad = admin.send(
        "PUT", f"/api/catalog/business-objects/{bo['id']}/components/order", {"ids": ids[:1]}
    )
    assert bad.status_code == 400
    admin.send("PATCH", f"/api/catalog/components/{ids[0]}", {"name": "Dependant"})
    assert admin.send("DELETE", f"/api/catalog/modules/{module['id']}").status_code == 409
    assert admin.send("DELETE", f"/api/catalog/business-objects/{bo['id']}").status_code == 409
    for cid in ids:
        assert admin.send("DELETE", f"/api/catalog/components/{cid}").status_code == 204
    assert admin.send("DELETE", f"/api/catalog/business-objects/{bo['id']}").status_code == 204
    assert admin.send("DELETE", f"/api/catalog/modules/{module['id']}").status_code == 204


def test_component_in_use_cannot_be_deleted(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    person = admin.get("/api/catalog").json()[0]["businessObjects"][0]["components"][0]
    response = admin.send("DELETE", f"/api/catalog/components/{person['id']}")
    assert response.status_code == 409
    assert "2 workspaces" in response.json()["detail"]
    assert "3 rules" in response.json()["detail"]


def test_component_nesting(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    worker = admin.get("/api/catalog").json()[0]["businessObjects"][0]
    relationship, terms = worker["components"][1], worker["components"][2]
    org_component = admin.get("/api/catalog").json()[0]["businessObjects"][1]["components"][0]

    nested = admin.send(
        "PATCH", f"/api/catalog/components/{terms['id']}", {"parentId": relationship["id"]}
    )
    assert nested.status_code == 200
    comps = {c["id"]: c for c in nested.json()[0]["businessObjects"][0]["components"]}
    assert comps[terms["id"]]["parentId"] == relationship["id"]

    # No loops, no cross-business-object nesting, parents can't be deleted.
    loop = admin.send(
        "PATCH", f"/api/catalog/components/{relationship['id']}", {"parentId": terms["id"]}
    )
    assert loop.status_code == 400
    cross = admin.send(
        "PATCH", f"/api/catalog/components/{terms['id']}", {"parentId": org_component["id"]}
    )
    assert cross.status_code == 400
    # A name-only change keeps the parent; an explicit null un-nests.
    renamed = admin.send("PATCH", f"/api/catalog/components/{terms['id']}", {"name": "Work Terms"})
    kept = {c["id"]: c for c in renamed.json()[0]["businessObjects"][0]["components"]}
    assert kept[terms["id"]]["parentId"] == relationship["id"]
    freed = admin.send("PATCH", f"/api/catalog/components/{terms['id']}", {"parentId": None})
    free = {c["id"]: c for c in freed.json()[0]["businessObjects"][0]["components"]}
    assert free[terms["id"]]["parentId"] is None


def module_named(tree: list[dict[str, Any]], name: str) -> dict[str, Any]:
    return next(m for m in tree if m["name"] == name)


def bo_named(module: dict[str, Any], name: str) -> dict[str, Any]:
    return next(b for b in module["businessObjects"] if b["name"] == name)


def test_a_business_object_moves_to_another_module(login: Callable[[str], Api]) -> None:
    """A module carries nothing of its own, so moving an object between two is
    a regrouping: it arrives whole, at the end of the module it lands in."""
    admin = login("admin")
    tree = admin.get("/api/catalog").json()
    organization = bo_named(module_named(tree, "Core HR"), "Organization")

    moved = admin.send(
        "PATCH",
        f"/api/catalog/business-objects/{organization['id']}",
        {"moduleId": module_named(tree, "Absence")["id"]},
    )
    assert moved.status_code == 200, moved.text
    after = moved.json()
    assert [b["name"] for b in module_named(after, "Core HR")["businessObjects"]] == ["Worker"]
    absence = module_named(after, "Absence")["businessObjects"]
    assert [b["name"] for b in absence] == ["Absence Records", "Organization"]
    arrived = bo_named(module_named(after, "Absence"), "Organization")
    assert [c["name"] for c in arrived["components"]] == [
        c["name"] for c in organization["components"]
    ]


def test_a_business_object_cannot_join_a_module_that_has_that_name(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    tree = admin.get("/api/catalog").json()
    absence = module_named(tree, "Absence")
    admin.send("POST", f"/api/catalog/modules/{absence['id']}/business-objects", {"name": "Worker"})
    clash = admin.send(
        "PATCH",
        f"/api/catalog/business-objects/{bo_named(module_named(tree, 'Core HR'), 'Worker')['id']}",
        {"moduleId": absence["id"]},
    )
    assert clash.status_code == 409
    assert "Absence already has Worker" in clash.json()["detail"]


def test_a_component_moves_to_another_business_object_with_what_nests_under_it(
    login: Callable[[str], Api],
) -> None:
    """A parent has to be in the same business object as its children, so the
    sub-components travel too - and the component itself arrives un-nested,
    because what it was under stayed behind."""
    admin = login("admin")
    core = module_named(admin.get("/api/catalog").json(), "Core HR")
    worker, organization = bo_named(core, "Worker"), bo_named(core, "Organization")
    contact = next(c for c in worker["components"] if c["name"] == "Contact Info")
    relationship = next(c for c in worker["components"] if c["name"] == "Work Relationship")
    # Its own pair to move, rather than two of the catalog's: the move is
    # refused for anything a workspace holds, anywhere in the subtree, and
    # which of the seeded components that leaves free is not this test's
    # subject.
    made = admin.send(
        "POST",
        f"/api/catalog/business-objects/{worker['id']}/components",
        {"name": "Visa", "parentId": contact["id"]},
    )
    assert made.status_code == 201, made.text
    visa = next(
        c
        for c in bo_named(module_named(made.json(), "Core HR"), "Worker")["components"]
        if c["name"] == "Visa"
    )
    # Contact Info nested under Work Relationship, with Visa under it.
    admin.send(
        "PATCH", f"/api/catalog/components/{contact['id']}", {"parentId": relationship["id"]}
    )

    moved = admin.send(
        "PATCH",
        f"/api/catalog/components/{contact['id']}",
        {"businessObjectId": organization["id"]},
    )
    assert moved.status_code == 200, moved.text
    core = module_named(moved.json(), "Core HR")
    assert "Contact Info" not in [c["name"] for c in bo_named(core, "Worker")["components"]]
    arrived = {c["name"]: c for c in bo_named(core, "Organization")["components"]}
    assert arrived["Contact Info"]["parentId"] is None
    assert arrived["Visa"]["parentId"] == contact["id"]
    assert visa["parentId"] == contact["id"]


def test_a_component_a_workspace_uses_does_not_move(login: Callable[[str], Api]) -> None:
    """Its staged rows came from the workbook of the business object it is
    under. Moving it would leave them reading from a workbook without it."""
    admin = login("admin")
    core = module_named(admin.get("/api/catalog").json(), "Core HR")
    person = next(c for c in bo_named(core, "Worker")["components"] if c["name"] == "PersonName")
    refused = admin.send(
        "PATCH",
        f"/api/catalog/components/{person['id']}",
        {"businessObjectId": bo_named(core, "Organization")["id"]},
    )
    assert refused.status_code == 409
    assert "2 workspaces" in refused.json()["detail"]


def test_a_component_cannot_join_a_business_object_that_has_that_name(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    core = module_named(admin.get("/api/catalog").json(), "Core HR")
    organization = bo_named(core, "Organization")
    contact = next(c for c in bo_named(core, "Worker")["components"] if c["name"] == "Contact Info")
    admin.send(
        "POST",
        f"/api/catalog/business-objects/{organization['id']}/components",
        {"name": "Contact Info"},
    )
    clash = admin.send(
        "PATCH",
        f"/api/catalog/components/{contact['id']}",
        {"businessObjectId": organization["id"]},
    )
    assert clash.status_code == 409
    assert "Organization already has Contact Info" in clash.json()["detail"]


def test_modules_reorder(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    ids = [m["id"] for m in admin.get("/api/catalog").json()]
    reordered = admin.send("PUT", "/api/catalog/modules/order", {"ids": list(reversed(ids))}).json()
    assert [m["id"] for m in reordered] == list(reversed(ids))


# -------------------------------------------------------------- workspaces
def test_analyst_lists_only_their_workspaces(login: Callable[[str], Api]) -> None:
    analyst = login("user")
    assert names(analyst.get("/api/workspaces").json()) == [
        "ACME UAT Migration",
        "ACME Prod Cutover",
    ]
    stark = next(
        w for w in login("admin").get("/api/workspaces").json() if w["name"] == "Stark Sandbox"
    )
    assert analyst.get(f"/api/workspaces/{stark['id']}").status_code == 404


def test_create_clone_restructure_and_delete_workspace(
    login: Callable[[str], Api], identity_db: Session
) -> None:
    admin = login("admin")
    source = admin.get("/api/workspaces").json()[0]  # ACME UAT Migration
    # Five rules somebody attached, and the built-in every component in a
    # workspace is given (`charlie.services.built_ins`): a rule in force is
    # counted whether a person put it there or joining the workspace did.
    written = 5
    total = written + len(source["componentIds"])
    assert source["ruleCount"] == total
    assert sum(source["rulesByComponent"].values()) == total
    user_id = next(u["id"] for u in admin.get("/api/users").json() if u["username"] == "Priya")

    clone = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "ACME UAT Rehearsal",
            "podId": source["podId"],
            "componentIds": source["componentIds"],
            "memberIds": [user_id],
            "cloneFrom": source["id"],
        },
    )
    assert clone.status_code == 201, clone.text
    clone = clone.json()
    # The source's own attachments, the built-ins among them: a clone is the
    # workspace it was taken from, so they are copied rather than re-given.
    assert clone["copiedRules"] == total
    assert clone["memberIds"] == [user_id]
    assert "ACME UAT Rehearsal" in names(login("Priya").get("/api/workspaces").json())

    # Keeping only one component detaches the rules on the rest.
    keep = source["componentIds"][:1]
    patched = admin.send("PATCH", f"/api/workspaces/{clone['id']}", {"componentIds": keep}).json()
    assert patched["componentIds"] == keep
    assert patched["droppedRules"] + patched["ruleCount"] == total

    assert admin.send("DELETE", f"/api/workspaces/{clone['id']}").status_code == 204
    assert admin.get(f"/api/workspaces/{clone['id']}").status_code == 404


def test_a_workspace_takes_its_own_copy_of_the_attributes(
    login: Callable[[str], Api],
) -> None:
    """Created from the library's template; cloned from the workspace it is a
    clone of, decisions and all. A clone of a workspace that stopped loading
    an attribute is another one of that workspace, not a fresh one."""
    admin = login("admin")
    source = admin.get("/api/workspaces").json()[0]
    component = source["componentIds"][0]
    attrs = {
        a["name"]: a
        for a in admin.get(
            f"/api/workspaces/{source['id']}/components/{component}/attributes"
        ).json()
    }
    off = next(name for name, a in attrs.items() if a["included"])
    admin.send(
        "PATCH",
        f"/api/workspaces/{source['id']}/components/{component}/attributes/{attrs[off]['id']}",
        {"field": "included", "value": False},
    )

    made = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "Fresh one",
            "podId": source["podId"],
            "componentIds": [component],
            "memberIds": [],
        },
    ).json()
    cloned = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "Another of these",
            "podId": source["podId"],
            "componentIds": [component],
            "memberIds": [],
            "cloneFrom": source["id"],
        },
    ).json()

    def included(workspace_id: int, name: str) -> bool:
        listed = admin.get(
            f"/api/workspaces/{workspace_id}/components/{component}/attributes"
        ).json()
        return bool(next(a for a in listed if a["name"] == name)["included"])

    assert included(made["id"], off) is True, "a new workspace starts where the library does"
    assert included(cloned["id"], off) is False, "a clone starts where its source stands"
    # And neither of them moves the one they came from.
    assert included(source["id"], off) is False


# ------------------------------------------- a component has to be ready
def _catalog_ids(admin: Api) -> dict[str, int]:
    return {
        c["name"]: c["id"]
        for m in admin.get("/api/catalog").json()
        for bo in m["businessObjects"]
        for c in bo["components"]
    }


def _drop_template(admin: Api, component_id: int) -> None:
    """Take a component's golden template out of the library, leaving the
    attributes it set: what `DELETE .../template` does, and the state a
    component is in before anybody has uploaded one."""
    gone = admin.send("DELETE", f"/api/catalog/components/{component_id}/template")
    assert gone.status_code == 204, gone.text


def test_a_component_with_no_template_is_skipped_when_a_workspace_is_created(
    login: Callable[[str], Api],
) -> None:
    """A component's attributes come from its template, so one without a
    template has nothing for a workspace to load. The rest of the structure
    is still made: choosing six components and forgetting one template is a
    missing file, not a reason to throw the other five away."""
    admin = login("admin")
    ids = _catalog_ids(admin)
    _drop_template(admin, ids["Assignment"])
    base = admin.get("/api/workspaces").json()[0]

    made = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "Ready components only",
            "podId": base["podId"],
            "componentIds": [ids["PersonName"], ids["Assignment"]],
            "memberIds": [],
        },
    )
    assert made.status_code == 201, made.text
    out = made.json()
    assert out["componentIds"] == [ids["PersonName"]]
    assert out["skippedComponents"] == ["Assignment"]


def test_a_structure_of_nothing_but_untemplated_components_is_refused(
    login: Callable[[str], Api],
) -> None:
    """Skipping every one of them leaves no workspace to make, so this is the
    one case where it is an error rather than a note on a success."""
    admin = login("admin")
    ids = _catalog_ids(admin)
    _drop_template(admin, ids["PersonName"])
    _drop_template(admin, ids["Assignment"])
    base = admin.get("/api/workspaces").json()[0]

    refused = admin.send(
        "POST",
        "/api/workspaces",
        {
            "name": "Nothing to load",
            "podId": base["podId"],
            "componentIds": [ids["PersonName"], ids["Assignment"]],
            "memberIds": [],
        },
    )
    assert refused.status_code == 400
    detail = refused.json()["detail"]
    assert "Assignment" in detail and "PersonName" in detail
    assert "no template in the HDL Library" in detail


def test_adding_a_component_with_no_template_skips_it(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    ids = _catalog_ids(admin)
    base = admin.get("/api/workspaces").json()[0]
    joining = next(c for c in ids.values() if c not in base["componentIds"])
    _drop_template(admin, joining)

    saved = admin.send(
        "PATCH",
        f"/api/workspaces/{base['id']}",
        {"componentIds": [*base["componentIds"], joining]},
    )
    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert joining not in out["componentIds"]
    assert out["componentIds"] == base["componentIds"]
    assert len(out["skippedComponents"]) == 1
    # And nothing left the workspace over it.
    assert out["removedComponents"] == 0 and out["droppedRules"] == 0


def test_a_component_already_in_a_workspace_keeps_its_place(
    login: Callable[[str], Api],
) -> None:
    """A template taken out of the library afterwards does not evict a
    component that is already loading here: there are rows staged against it,
    and taking it out is something somebody does on purpose."""
    admin = login("admin")
    base = admin.get("/api/workspaces").json()[0]
    here = base["componentIds"][0]
    _drop_template(admin, here)

    saved = admin.send(
        "PATCH", f"/api/workspaces/{base['id']}", {"componentIds": base["componentIds"]}
    )
    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert out["componentIds"] == base["componentIds"]
    assert out["skippedComponents"] == []


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"name": "ACME UAT Migration"}, 409),
        ({"componentIds": []}, 422),
        ({"componentIds": [99999]}, 400),
        ({"podId": 99999}, 400),
        ({"memberIds": [1]}, 400),  # admin, not an analyst
    ],
)
def test_workspace_validation(
    login: Callable[[str], Api], body: dict[str, Any], status: int
) -> None:
    admin = login("admin")
    base = admin.get("/api/workspaces").json()[0]
    request = {
        "name": "Fresh",
        "podId": base["podId"],
        "componentIds": base["componentIds"],
        **body,
    }
    assert admin.send("POST", "/api/workspaces", request).status_code == status


# -------------------------------------------------------------------- users
def test_users_list_joins_identity_and_access(login: Callable[[str], Api]) -> None:
    users = {u["username"]: u for u in login("admin").get("/api/users").json()}
    assert users["user"]["role"] == "analyst"
    assert len(users["user"]["workspaceIds"]) == 2
    assert len(users["user"]["loadPodIds"]) == 1
    assert len(users["acme.customer"]["customerPodIds"]) == 3
    assert users["admin"]["workspaceIds"] == []


def test_user_lifecycle(login: Callable[[str], Api], app_db: Session) -> None:
    admin = login("admin")
    workspace_id = admin.get("/api/workspaces").json()[0]["id"]
    created = admin.send(
        "POST",
        "/api/users",
        {"username": "maria", "email": "Maria@Customer.example", "workspaceIds": [workspace_id]},
    )
    assert created.status_code == 201, created.text
    maria = created.json()
    assert maria["email"] == "maria@customer.example"
    assert maria["workspaceIds"] == [workspace_id]

    dup = admin.send("POST", "/api/users", {"username": "maria", "email": "other@x.example"})
    assert dup.status_code == 409
    no_pods = admin.send(
        "POST", "/api/users", {"username": "cust", "email": "c@x.example", "role": "customer"}
    )
    assert no_pods.status_code == 400

    # Promoting to admin drops per-workspace membership (admins reach all).
    promoted = admin.send("PATCH", f"/api/users/{maria['id']}", {"role": "admin"}).json()
    assert promoted["role"] == "admin" and promoted["workspaceIds"] == []

    assert admin.send("DELETE", f"/api/users/{maria['id']}").status_code == 204
    assert "maria" not in [u["username"] for u in admin.get("/api/users").json()]


def test_deactivating_signs_the_person_out(login: Callable[[str], Api], app_db: Session) -> None:
    analyst = login("user")
    admin = login("admin")
    uid = next(u["id"] for u in admin.get("/api/users").json() if u["username"] == "user")
    assert admin.send("PATCH", f"/api/users/{uid}", {"active": False}).json()["active"] is False
    assert app_db.scalars(select(AuthSession).where(AuthSession.user_id == uid)).all() == []
    assert analyst.get("/api/workspaces").status_code == 401


def test_admin_cannot_lock_themselves_out(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    me = next(u for u in admin.get("/api/users").json() if u["username"] == "admin")
    assert admin.send("PATCH", f"/api/users/{me['id']}", {"role": "analyst"}).status_code == 409
    assert admin.send("PATCH", f"/api/users/{me['id']}", {"active": False}).status_code == 409
    assert admin.send("DELETE", f"/api/users/{me['id']}").status_code == 409


# -------------------------------------------------------------------- rules
def rule_named(api: Api, name: str) -> dict[str, Any]:
    return next(r for r in api.get("/api/rules").json() if r["name"] == name)


def test_rule_workflow_draft_configured_approved(login: Callable[[str], Api]) -> None:
    analyst, admin = login("user"), login("admin")
    component = admin.get("/api/catalog").json()[0]["businessObjects"][0]["components"][0]
    created = analyst.send(
        "POST",
        "/api/rules",
        {
            "name": "First name present",
            "componentId": component["id"],
            "sql": 'SELECT line_number FROM "PersonName" WHERE "FirstName" IS NULL',
        },
    )
    assert created.status_code == 201, created.text
    rule = created.json()
    assert rule["status"] == "draft" and rule["authorName"] == "user"

    # Approving an untested rule is refused; testing moves it on.
    assert admin.send("POST", f"/api/rules/{rule['id']}/approve", {}).status_code == 409
    # A draft can still be sent back, though: seeing what is wrong with
    # somebody's draft does not wait on their running it first.
    early = admin.send("POST", f"/api/rules/{rule['id']}/reject", {"note": "Name it better"})
    assert early.status_code == 200, early.text
    assert early.json()["status"] == "draft" and early.json()["reviewNote"] == "Name it better"
    check = analyst.send("POST", f"/api/rules/{rule['id']}/test").json()
    assert check["ok"] and check["status"] == "configured"
    assert check["tables"] == ["PersonName"]

    # Sent back with a note, then fixed, tested and approved.
    assert admin.send("POST", f"/api/rules/{rule['id']}/reject", {"note": ""}).status_code == 400
    back = admin.send("POST", f"/api/rules/{rule['id']}/reject", {"note": "Trim first"}).json()
    assert back["status"] == "draft" and back["reviewNote"] == "Trim first"
    analyst.send(
        "PATCH",
        f"/api/rules/{rule['id']}",
        {"sql": 'SELECT line_number FROM "PersonName" WHERE "FirstName" = \'\''},
    )
    analyst.send("POST", f"/api/rules/{rule['id']}/test")
    approved = admin.send("POST", f"/api/rules/{rule['id']}/approve", {}).json()
    assert approved["status"] == "approved" and approved["reviewedBy"] == "admin"

    # Once approved, only an admin may change it; an SQL change resets approval.
    assert analyst.send("PATCH", f"/api/rules/{rule['id']}", {"name": "x"}).status_code == 403
    unknown = admin.send("PATCH", f"/api/rules/{rule['id']}", {"sql": "SELECT 2 FROM t"})
    assert unknown.status_code == 400 and "Table t does not exist" in unknown.text
    # An error rejects the records it flags, so its SQL has to name them.
    blind = admin.send("PATCH", f"/api/rules/{rule['id']}", {"sql": 'SELECT 2 FROM "PersonName"'})
    assert blind.status_code == 400 and "has to be able to name them" in blind.text
    reset = admin.send(
        "PATCH",
        f"/api/rules/{rule['id']}",
        {"sql": 'SELECT line_number FROM "PersonName" WHERE "LastName" = \'\''},
    ).json()
    assert reset["status"] == "draft"
    wording = admin.send("PATCH", f"/api/rules/{rule['id']}", {"description": "Clearer"}).json()
    assert wording["status"] == "draft" and wording["description"] == "Clearer"


def test_a_tickful_of_rules_is_approved_and_deleted_at_once(login: Callable[[str], Api]) -> None:
    """Both bulk actions report rather than refuse.

    The point of each is the rules it could not touch: a reviewer ticking
    twelve and getting a 409 about the one draft among them learns nothing
    about the other eleven, and has no way to tell which is which.
    """
    analyst, admin = login("user"), login("admin")
    waiting = rule_named(admin, "Assignment number format")  # tested, awaiting approval
    draft = rule_named(admin, "Contact email looks valid")  # never tested, Priya's
    settled = rule_named(admin, "Person Number Required")  # approved already
    builtin = rule_named(admin, "Required Values")  # generated per component

    # Approving is an administrator's, here as in the single approval.
    refused = analyst.send("POST", "/api/rules/approve", {"ids": [waiting["id"]]})
    assert refused.status_code == 403

    out = admin.send(
        "POST",
        "/api/rules/approve",
        {"ids": [waiting["id"], draft["id"], settled["id"], 9999], "note": "Read together"},
    )
    assert out.status_code == 200, out.text
    report = out.json()
    assert report["done"] == ["Assignment number format"]
    assert [(s["name"], s["reason"]) for s in report["skipped"]] == [
        (
            "Contact email looks valid",
            "It is a draft: it has to pass a test before it can be approved.",
        ),
        ("Person Number Required", "It is already approved."),
        ("Rule #9999", "It is not in the library any more. Reload and look again."),
    ]
    after = rule_named(admin, "Assignment number format")
    assert after["status"] == "approved"
    assert after["reviewedBy"] == "admin" and after["reviewNote"] == "Read together"

    # Deleting takes what this account may delete and names back the rest.
    ids = f"ids={builtin['id']}&ids={draft['id']}"
    mine = analyst.send("DELETE", f"/api/rules?{ids}")
    assert mine.status_code == 200, mine.text
    assert mine.json()["done"] == []
    assert [s["reason"] for s in mine.json()["skipped"]] == [
        "It is built in and cannot be deleted.",
        "Only Priya or an administrator can change that rule.",
    ]

    gone = admin.send("DELETE", f"/api/rules?{ids}").json()
    assert gone["done"] == ["Contact email looks valid"]
    assert [s["name"] for s in gone["skipped"]] == ["Required Values"]
    names = [r["name"] for r in admin.get("/api/rules").json()]
    assert "Contact email looks valid" not in names and "Required Values" in names


@pytest.mark.parametrize(
    "sql", ['DELETE FROM "PersonName"', "SELECT 1; DROP TABLE users", "", "not sql at all"]
)
def test_unsafe_or_invalid_sql_is_rejected(login: Callable[[str], Api], sql: str) -> None:
    admin = login("admin")
    component = admin.get("/api/catalog").json()[0]["businessObjects"][0]["components"][0]
    body = {"name": "Bad", "componentId": component["id"], "sql": sql}
    assert admin.send("POST", "/api/rules", body).status_code == 400


def test_only_the_author_edits_a_draft(login: Callable[[str], Api]) -> None:
    rule = rule_named(login("admin"), "Assignment number format")  # configured, by user
    assert (
        login("Priya").send("PATCH", f"/api/rules/{rule['id']}", {"name": "x"}).status_code == 403
    )
    assert login("user").send("PATCH", f"/api/rules/{rule['id']}", {"name": "y"}).status_code == 200


def test_built_in_rules_cannot_be_deleted(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    common = next(r for r in admin.get("/api/rules").json() if r["scope"] == "common")
    assert admin.send("DELETE", f"/api/rules/{common['id']}").status_code == 409
    assert admin.send("PATCH", f"/api/rules/{common['id']}", {"sql": "SELECT 1"}).status_code == 409


def test_rule_usage_counts(login: Callable[[str], Api]) -> None:
    assert rule_named(login("admin"), "Person Number Required")["usage"] == 2


# ----------------------------------------------------------------- overview
def test_overview_counts(login: Callable[[str], Api], app_db: Session) -> None:
    overview = login("admin").get("/api/overview").json()
    assert overview["workspaces"] == len(SEED["workspaces"])
    assert overview["pods"] == len(SEED["pods"])
    assert overview["rules"] == len(SEED["rules"])
    assert overview["rulesAwaitingApproval"] == sum(
        r["status"] == "configured" for r in SEED["rules"]
    )
    assert overview["podsWithoutCredentials"] == sum(
        not (p.get("oracleUser") and p.get("secret_set")) for p in SEED["pods"]
    )
    assert len(app_db.scalars(select(Workspace)).all()) == overview["workspaces"]


def test_deleting_a_workspace_removes_what_hangs_off_it(
    login: Callable[[str], Api], app_db: Session
) -> None:
    from charlie.models import WorkspaceComponent, WorkspaceRule

    admin = login("admin")
    workspace = admin.get("/api/workspaces").json()[0]
    assert admin.send("DELETE", f"/api/workspaces/{workspace['id']}").status_code == 204
    app_db.expire_all()
    for model in (WorkspaceComponent, WorkspaceRule):
        rows = app_db.scalars(select(model).where(model.workspace_id == workspace["id"])).all()
        assert rows == [], model.__name__
