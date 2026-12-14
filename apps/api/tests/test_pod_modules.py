"""A pod runs modules of the HDL Library, and the page narrows by them.

A report belongs to one module, because a report is about one subject area.
A pod is a Fusion instance, and an instance runs several at once - Core HR
and Absence and Payroll on the same environment - so this is many to many
and a pod with none recorded is a pod nobody has said yet, not one that runs
nothing.

The modules are the HDL Library's own, as a report's are, so the two cannot
drift apart and a rename reaches every pod that runs it.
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


def pod(admin: Api, name: str, **changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"name": name, "customer": "ACME Corporation", "env": "UAT"}
    body.update(changes)
    made = admin.send("POST", "/api/pods", body)
    assert made.status_code == 201, made.text
    out: dict[str, Any] = made.json()
    return out


def test_a_pod_runs_several_modules_at_once(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core, absence = module(admin, "Core HR"), module(admin, "Absence")
    made = pod(admin, "MOD-MANY", moduleIds=[core, absence])
    assert sorted(made["moduleIds"]) == sorted([core, absence])
    # By name, ordered, so the chips on the row read the same way every time.
    assert made["moduleNames"] == ["Absence", "Core HR"]


def test_a_pod_with_no_modules_is_one_nobody_has_said_yet(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    made = pod(admin, "MOD-NONE")
    assert made["moduleIds"] == []
    assert made["moduleNames"] == []


def test_the_set_is_replaced_whole_so_unticking_takes_one_off(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core, absence = module(admin, "Core HR"), module(admin, "Absence")
    made = pod(admin, "MOD-SWAP", moduleIds=[core, absence])
    changed = admin.send("PATCH", f"/api/pods/{made['id']}", {"moduleIds": [absence]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["moduleNames"] == ["Absence"]


def test_leaving_the_field_out_leaves_the_modules_alone(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core = module(admin, "Core HR")
    made = pod(admin, "MOD-KEEP", moduleIds=[core])
    changed = admin.send("PATCH", f"/api/pods/{made['id']}", {"customer": "ACME Two"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["moduleNames"] == ["Core HR"]


def test_a_module_the_library_has_not_got_is_refused(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    refused = admin.send(
        "POST", "/api/pods", {"name": "MOD-BAD", "customer": "ACME", "moduleIds": [9999]}
    )
    assert refused.status_code == 400
    assert "not in the HDL Library" in refused.json()["detail"]


def test_the_same_module_twice_is_the_same_claim(login: Callable[[str], Api]) -> None:
    """A duplicate would break the primary key, and refusing says nothing the
    caller can act on: the second tick is the same answer as the first."""
    admin = login("admin")
    core = module(admin, "Core HR")
    made = pod(admin, "MOD-DUPE", moduleIds=[core, core])
    assert made["moduleIds"] == [core]


def test_a_rename_in_the_library_reaches_every_pod_that_runs_it(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    spare = module(admin, "Benefits")
    made = pod(admin, "MOD-RENAME", moduleIds=[spare])
    renamed = admin.send("PATCH", f"/api/catalog/modules/{spare}", {"name": "Benefits US"})
    assert renamed.status_code == 200, renamed.text
    listed = [p for p in admin.get("/api/pods").json() if p["id"] == made["id"]]
    assert listed[0]["moduleNames"] == ["Benefits US"]


def test_a_module_a_pod_runs_cannot_be_deleted_out_from_under_it(
    login: Callable[[str], Api],
) -> None:
    admin = login("admin")
    spare = module(admin, "Recruiting")
    pod(admin, "MOD-HOLD", moduleIds=[spare])
    refused = admin.send("DELETE", f"/api/catalog/modules/{spare}")
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert "MOD-HOLD" in detail
    assert "run by 1 pod" in detail


def test_deleting_a_pod_takes_its_module_rows_with_it(login: Callable[[str], Api]) -> None:
    """CASCADE on the pod, RESTRICT on the module: losing the environment is
    no reason to keep a row saying it ran something, and the module it named
    is free again once it is gone."""
    admin = login("admin")
    spare = module(admin, "Compensation")
    made = pod(admin, "MOD-GONE", moduleIds=[spare])
    gone = admin.send("DELETE", f"/api/pods/{made['id']}")
    assert gone.status_code == 204, gone.text
    freed = admin.send("DELETE", f"/api/catalog/modules/{spare}")
    assert freed.status_code == 204, freed.text


def test_the_audit_says_which_modules_a_pod_was_given(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    core = module(admin, "Core HR")
    made = pod(admin, "MOD-AUDIT", moduleIds=[core])
    events = admin.get("/api/audit/events?entity=pod").json()
    created = next(
        e for e in events if e["action"] == "create" and e["after"]["name"] == "MOD-AUDIT"
    )
    assert created["after"]["modules"] == ["Core HR"]
    assert made["moduleNames"] == ["Core HR"]
