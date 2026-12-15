"""A pod loads from the reports it was given, not from the whole library.

The Report Library is one list shared by every customer. Offering all of it
on every pod made the same choice again on every load, from a list that
grows with every customer, and nothing on a pod said which reports that
environment was actually for.

So the set is picked per pod. The pod's dialog offers those and no others,
and a batch is bounded by them however it is asked for - by name or by
category - because a request for a report the pod was not given did not come
from somebody looking at the pod.
"""

from collections.abc import Callable
from typing import Any

from tests.conftest import Api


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


def loadable(admin: Api) -> dict[str, Any]:
    """A seeded pod a batch may actually be started against.

    Starting one needs a service account, a stored password and a last Test
    that came back Connected, and only the seed has a pod in that state: a
    pod made here has never been tested, and the API says so rather than
    queueing work against an environment nobody has reached.
    """
    found = next(p for p in admin.get("/api/pods").json() if p["status"] == "Connected")
    return dict(found)


def pod(admin: Api, name: str, **changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"name": name, "customer": "ACME Corporation", "env": "UAT"}
    body.update(changes)
    made = admin.send("POST", "/api/pods", body)
    assert made.status_code == 201, made.text
    out: dict[str, Any] = made.json()
    return out


def test_a_pod_is_given_the_reports_it_loads_from(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    one, two = report(admin, "RP Legislations"), report(admin, "RP Grades")
    made = pod(admin, "RPT-GIVEN", reportIds=[one["id"], two["id"]])
    assert sorted(made["reportIds"]) == sorted([one["id"], two["id"]])


def test_a_new_pod_has_none_until_somebody_says(login: Callable[[str], Api]) -> None:
    """Not a mistake to be defaulted away: an environment nobody has set up
    is different from one set up to load everything, and only the first is
    something the page can ask about."""
    admin = login("admin")
    assert pod(admin, "RPT-FRESH")["reportIds"] == []


def test_the_set_is_replaced_whole(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    one, two = report(admin, "RP One"), report(admin, "RP Two")
    made = pod(admin, "RPT-SWAP", reportIds=[one["id"], two["id"]])
    changed = admin.send("PATCH", f"/api/pods/{made['id']}", {"reportIds": [two["id"]]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["reportIds"] == [two["id"]]


def test_leaving_the_field_out_leaves_them_alone(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    one = report(admin, "RP Keep")
    made = pod(admin, "RPT-KEEP", reportIds=[one["id"]])
    changed = admin.send("PATCH", f"/api/pods/{made['id']}", {"customer": "ACME Two"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["reportIds"] == [one["id"]]


def test_a_report_the_library_has_not_got_is_refused(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    refused = admin.send(
        "POST", "/api/pods", {"name": "RPT-BAD", "customer": "ACME", "reportIds": [9999]}
    )
    assert refused.status_code == 400
    assert "not in the Report Library" in refused.json()["detail"]


def test_deleting_a_report_takes_it_off_every_pod(login: Callable[[str], Api]) -> None:
    """CASCADE, unlike a module's RESTRICT: a module is a name the catalog
    owns and a pod points at, but a report that is gone from the library is
    not a report any pod could still run."""
    admin = login("admin")
    one, two = report(admin, "RP Going"), report(admin, "RP Staying")
    made = pod(admin, "RPT-CASCADE", reportIds=[one["id"], two["id"]])
    gone = admin.send("DELETE", f"/api/reports/{one['id']}")
    assert gone.status_code in (200, 204), gone.text
    after = next(p for p in admin.get("/api/pods").json() if p["id"] == made["id"])
    assert after["reportIds"] == [two["id"]]


def test_adding_a_report_to_the_library_puts_it_on_no_pod(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    made = pod(admin, "RPT-UNTOUCHED")
    report(admin, "RP Later")
    after = next(p for p in admin.get("/api/pods").json() if p["id"] == made["id"])
    assert after["reportIds"] == []


def test_a_batch_by_category_runs_only_the_pods_own(login: Callable[[str], Api]) -> None:
    """ "Every lookup report" means every one this pod has, not every one in
    a library shared with every other customer."""
    admin = login("admin")
    mine, theirs = report(admin, "RP Mine"), report(admin, "RP Theirs")
    made = loadable(admin)
    given = admin.send("PATCH", f"/api/pods/{made['id']}", {"reportIds": [mine["id"]]})
    assert given.status_code == 200, given.text
    started = admin.send("POST", f"/api/pods/{made['id']}/reference/loads", {})
    assert started.status_code == 202, started.text
    names = [i["reportName"] for i in started.json()["items"]]
    assert names == ["RP Mine"]
    assert theirs["name"] not in names


def test_naming_a_report_the_pod_was_not_given_is_refused(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    mine, theirs = report(admin, "RP Named"), report(admin, "RP Unnamed")
    made = loadable(admin)
    given = admin.send("PATCH", f"/api/pods/{made['id']}", {"reportIds": [mine["id"]]})
    assert given.status_code == 200, given.text
    refused = admin.send(
        "POST", f"/api/pods/{made['id']}/reference/loads", {"reportIds": [theirs["id"]]}
    )
    assert refused.status_code == 404
    detail = refused.json()["detail"]
    # Not "no such report": it exists, it is just not this pod's.
    assert "Not among this pod's reports" in detail
    assert "Add it to the pod first" in detail


def test_only_an_administrator_changes_what_a_pod_loads(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    one = report(admin, "RP Guarded")
    made = pod(admin, "RPT-GUARD", reportIds=[one["id"]])
    refused = login("user").send("PATCH", f"/api/pods/{made['id']}", {"reportIds": []})
    assert refused.status_code == 403
