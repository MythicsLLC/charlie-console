"""The identity cache: fast, correct after writes, and resilient to Neon outages."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from charlie.auth.directory import Account, UserDirectory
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


def test_put_and_invalidate() -> None:
    directory = UserDirectory(ttl_seconds=60)
    identity = FlakyIdentity(make_user())
    account = Account.of(make_user(role=Role.customer))
    directory.put(account)
    assert directory.get(identity, 7) == account  # type: ignore[arg-type]
    directory.invalidate(7)
    assert directory.get(identity, 7) != account  # type: ignore[arg-type]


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
