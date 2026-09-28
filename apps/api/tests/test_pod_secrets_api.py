"""Pods API: write-only passwords, and Test running the real handshake."""

import json
from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import AuditEvent, Pod, PodSecret, PodStatus
from charlie.oracle.client import Handshake
from charlie.routers import pods as pods_router
from tests.conftest import Api

PASSWORD = "Corr3ct-Horse-pässwörd"


def new_pod(admin: Api, **fields: Any) -> dict[str, Any]:
    body = {
        "name": "WAYNE-UAT",
        "customer": "Wayne",
        "env": "UAT",
        "baseUrl": "https://wayne-uat.fa.oraclecloud.com",
        "serviceAccount": "SVC_HDL",
        **fields,
    }
    created = admin.send("POST", "/api/pods", body)
    assert created.status_code == 201, created.text
    pod: dict[str, Any] = created.json()
    return pod


def audit_text(app_db: Session) -> str:
    rows = app_db.scalars(select(AuditEvent)).all()
    return json.dumps([[e.action, e.before, e.after] for e in rows], default=str)


@pytest.fixture
def handshakes(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, str]]:
    """Replaces the network: records (url, account, password), answers Connected."""
    calls: list[tuple[str, str, str]] = []

    def fake(pod: Pod, password: str) -> Handshake:
        calls.append((pod.base_url, pod.service_account, password))
        return Handshake(PodStatus.connected, "HDL REST answered in 42 ms")

    monkeypatch.setattr(pods_router, "handshake_pod", fake)
    return calls


# ------------------------------------------------------------- the password
def test_an_admin_stores_a_password_that_is_never_shown(
    login: Callable[[str], Api], app_db: Session
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    assert pod["secretSet"] is False and pod["secretSetAt"] is None

    stored = admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    assert stored.status_code == 200, stored.text
    out = stored.json()
    assert out["secretSet"] is True
    assert out["secretSetBy"] == "admin" and out["secretSetAt"]
    for response in (stored, admin.get("/api/pods"), admin.get("/api/overview")):
        assert PASSWORD not in response.text
    assert PASSWORD not in audit_text(app_db)
    assert "set password" in audit_text(app_db)
    row = app_db.get(PodSecret, pod["id"])
    assert row is not None and PASSWORD.encode() not in row.ciphertext


def test_replacing_and_clearing(login: Callable[[str], Api], app_db: Session) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": "first"})
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": "second"})
    cleared = admin.send("DELETE", f"/api/pods/{pod['id']}/secret")
    assert cleared.status_code == 200 and cleared.json()["secretSet"] is False
    assert app_db.get(PodSecret, pod["id"]) is None
    assert admin.send("DELETE", f"/api/pods/{pod['id']}/secret").status_code == 404


@pytest.mark.parametrize("password", ["", "x" * 201])
def test_bad_passwords_are_refused_without_echoing_them(
    login: Callable[[str], Api], password: str
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    refused = admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": password})
    assert refused.status_code == 422
    if password:
        assert password not in refused.text


def test_only_administrators_touch_passwords(login: Callable[[str], Api]) -> None:
    pod = new_pod(login("admin"))
    analyst = login("user")
    path = f"/api/pods/{pod['id']}/secret"
    assert analyst.send("PUT", path, {"password": PASSWORD}).status_code == 403
    assert analyst.send("DELETE", path).status_code == 403
    assert analyst.send("POST", f"/api/pods/{pod['id']}/test").status_code == 403


# ----------------------------------------------------------------- Test
def test_test_sends_the_stored_password_and_records_the_result(
    login: Callable[[str], Api], app_db: Session, handshakes: list[tuple[str, str, str]]
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    tested = admin.send("POST", f"/api/pods/{pod['id']}/test").json()
    assert handshakes == [("https://wayne-uat.fa.oraclecloud.com", "SVC_HDL", PASSWORD)]
    assert tested["status"] == "Connected"
    assert tested["checkDetail"] == "HDL REST answered in 42 ms"
    assert tested["checkedBy"] == "admin" and tested["checkedAt"]
    assert "HDL REST answered in 42 ms" in audit_text(app_db)
    assert PASSWORD not in audit_text(app_db)


@pytest.mark.parametrize(
    "fields", [{"serviceAccount": ""}, {}], ids=["no service account", "no password"]
)
def test_test_needs_an_account_and_a_password(
    login: Callable[[str], Api], handshakes: list[Any], fields: dict[str, str]
) -> None:
    admin = login("admin")
    pod = new_pod(admin, **fields)
    refused = admin.send("POST", f"/api/pods/{pod['id']}/test")
    assert refused.status_code == 400
    assert refused.json()["detail"] == "Set the service account and its password first"
    assert handshakes == []


def test_test_refuses_a_non_https_url(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    pod = new_pod(admin, baseUrl="http://wayne.example")
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    refused = admin.send("POST", f"/api/pods/{pod['id']}/test")
    assert refused.status_code == 400
    assert refused.json()["detail"] == "The pod URL must start with https://"


def test_a_password_this_server_cannot_open_asks_for_it_again(
    login: Callable[[str], Api], app_db: Session, handshakes: list[Any]
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    row = app_db.get(PodSecret, pod["id"])
    assert row is not None
    row.key_version = "v9"  # as after restoring a backup under another keyring
    app_db.commit()
    tested = admin.send("POST", f"/api/pods/{pod['id']}/test").json()
    assert tested["status"] == "Unreachable"
    assert tested["checkDetail"] == (
        "This server cannot decrypt the stored password (key v9 is not in POD_SECRET_KEYS). "
        "Enter the password again."
    )
    assert handshakes == []


@pytest.mark.parametrize(
    "change",
    [
        {"baseUrl": "https://wayne-uat2.fa.oraclecloud.com"},
        {"serviceAccount": "SVC_OTHER"},
        {"password": "new"},
        {"clear": True},
    ],
)
def test_changing_what_the_check_used_makes_the_pod_untested(
    login: Callable[[str], Api], handshakes: list[Any], change: dict[str, Any]
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    path = f"/api/pods/{pod['id']}"
    admin.send("PUT", f"{path}/secret", {"password": PASSWORD})
    assert admin.send("POST", f"{path}/test").json()["status"] == "Connected"
    if "password" in change:
        after = admin.send("PUT", f"{path}/secret", change).json()
    elif "clear" in change:
        after = admin.send("DELETE", f"{path}/secret").json()
    else:
        after = admin.send("PATCH", path, change).json()
    assert after["status"] == "Not tested" and after["checkDetail"] == ""


def test_renaming_the_customer_keeps_the_result(
    login: Callable[[str], Api], handshakes: list[Any]
) -> None:
    admin = login("admin")
    pod = new_pod(admin)
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    admin.send("POST", f"/api/pods/{pod['id']}/test")
    after = admin.send("PATCH", f"/api/pods/{pod['id']}", {"customer": "Wayne Ent."}).json()
    assert after["status"] == "Connected"


def test_the_overview_counts_pods_missing_a_password(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    before = admin.get("/api/overview").json()["podsWithoutCredentials"]
    pod = new_pod(admin)  # a service account, no password yet
    assert admin.get("/api/overview").json()["podsWithoutCredentials"] == before + 1
    admin.send("PUT", f"/api/pods/{pod['id']}/secret", {"password": PASSWORD})
    assert admin.get("/api/overview").json()["podsWithoutCredentials"] == before
