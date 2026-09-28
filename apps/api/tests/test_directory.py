"""The identity cache: fast, correct after writes, and resilient to Neon outages."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from charlie.auth.directory import UserDirectory
from charlie.config import Settings
from charlie.models import Role, User
from tests.conftest import sign_in


class FlakyIdentity:
    """Stands in for a Neon session: counts reads, and can be 'down'."""

    def __init__(self, user: User | None) -> None:
        self.user = user
        self.down = False
        self.reads = 0

    def get(self, model: Any, ident: int) -> User | None:
        self.reads += 1
        if self.down:
            raise OperationalError("SELECT", {}, Exception("connection refused"))
        return self.user

    def rollback(self) -> None:
        pass


def make_user(**overrides: Any) -> User:
    fields = {"id": 7, "username": "priya", "display_name": "Priya", "role": Role.analyst}
    return User(**{**fields, "active": True, **overrides})


def test_fresh_entries_skip_the_database() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    db: Session = identity  # type: ignore[assignment]
    assert directory.get(db, 7) == directory.get(db, 7)
    assert identity.reads == 1


def test_stale_entries_are_reread() -> None:
    directory = UserDirectory(ttl_seconds=0)
    identity = FlakyIdentity(make_user())
    db: Session = identity  # type: ignore[assignment]
    directory.get(db, 7)
    identity.user = make_user(role=Role.admin)
    account = directory.get(db, 7)
    assert account is not None and account.role is Role.admin
    assert identity.reads == 2


def test_outage_serves_the_last_known_record() -> None:
    directory = UserDirectory(ttl_seconds=0)
    identity = FlakyIdentity(make_user())
    db: Session = identity  # type: ignore[assignment]
    first = directory.get(db, 7)
    identity.down = True
    assert directory.get(db, 7) == first


def test_outage_without_a_record_is_a_503() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    identity.down = True
    with pytest.raises(Exception) as err:
        directory.get(identity, 7)  # type: ignore[arg-type]
    assert getattr(err.value, "status_code", None) == 503


def test_unknown_users_are_cached_as_missing() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(None)
    assert directory.get(identity, 7) is None  # type: ignore[arg-type]
    assert directory.get(identity, 7) is None  # type: ignore[arg-type]
    assert identity.reads == 1


def test_invalidate_rereads() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    directory.get(identity, 7)  # type: ignore[arg-type]
    identity.user = make_user(role=Role.customer)
    directory.invalidate(7)
    account = directory.get(identity, 7)  # type: ignore[arg-type]
    assert account is not None and account.role is Role.customer


def test_a_newer_revision_rereads() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    directory.get(identity, 7, revision=0)  # type: ignore[arg-type]
    identity.user = make_user(role=Role.customer)
    account = directory.get(identity, 7, revision=1)  # type: ignore[arg-type]
    assert account is not None and account.role is Role.customer
    assert directory.get(identity, 7, revision=1) is not None  # type: ignore[arg-type]
    assert identity.reads == 2


def test_an_outage_serves_the_last_record_even_at_a_newer_revision() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    first = directory.get(identity, 7, revision=0)  # type: ignore[arg-type]
    identity.down = True
    assert directory.get(identity, 7, revision=1) == first  # type: ignore[arg-type]


def test_cached_session_survives_identity_outage(
    make_client: Callable[[Settings], TestClient], users: dict[str, User]
) -> None:
    """End to end: a signed-in user keeps working while Neon is down."""
    from charlie.db import get_identity_db

    client = make_client(
        Settings(env="test", auth_mode="dev", cookie_secure=False, user_cache_seconds=0)
    )
    sign_in(client, "admin")
    assert client.get("/api/me").status_code == 200

    def unreachable() -> Any:
        raise OperationalError("connect", {}, Exception("Neon is down"))

    class DownSession:
        def get(self, *args: Any) -> Any:
            return unreachable()

        def rollback(self) -> None:
            pass

        def execute(self, *args: Any) -> Any:
            return unreachable()

    app = client.app
    app.dependency_overrides[get_identity_db] = lambda: DownSession()  # type: ignore[attr-defined]
    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["username"] == "admin"
    assert client.get("/api/health/ready").status_code == 200
    assert client.get("/api/health/identity").status_code == 503


# --------------------------------------------- more than one API worker
def _two_workers(make_client: Callable[[Settings], TestClient]) -> tuple[TestClient, TestClient]:
    """Two apps over the same databases, as `uvicorn --workers 2` runs them:
    each has its own cache, and a browser's requests land on either."""
    settings = Settings(env="test", auth_mode="dev", cookie_secure=False, user_cache_seconds=60)
    return make_client(settings), make_client(settings)


def _same_browser(a: TestClient, b: TestClient) -> None:
    for name, value in a.cookies.items():
        b.cookies.set(name, value)


def test_a_preference_saved_on_one_worker_is_seen_by_the_other(
    make_client: Callable[[Settings], TestClient], users: dict[str, User]
) -> None:
    a, b = _two_workers(make_client)
    csrf = sign_in(a, "user")
    _same_browser(a, b)
    assert b.get("/api/me").json()["theme"] is None  # b now caches the record

    saved = a.put("/api/me/preferences", json={"theme": "dark"}, headers={"X-CSRF-Token": csrf})
    assert saved.status_code == 200, saved.text
    assert b.get("/api/me").json()["theme"] == "dark"


def test_a_role_change_on_one_worker_takes_effect_on_the_other(
    make_client: Callable[[Settings], TestClient], users: dict[str, User]
) -> None:
    """Role gates read the cached record; a stale one would keep old rights."""
    a, b = _two_workers(make_client)
    admin_csrf = sign_in(a, "admin")
    browser = make_client(Settings(env="test", auth_mode="dev", cookie_secure=False))
    sign_in(browser, "user")
    _same_browser(browser, b)
    assert b.get("/api/me").json()["role"] == "analyst"  # b caches the record

    changed = a.patch(
        f"/api/users/{users['user'].id}",
        json={"role": "admin"},
        headers={"X-CSRF-Token": admin_csrf},
    )
    assert changed.status_code == 200, changed.text
    assert b.get("/api/me").json()["role"] == "admin"
