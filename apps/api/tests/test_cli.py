"""Server-side commands: users, maintenance, migrate."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie import maintenance, migrate
from charlie import users as users_cli
from charlie.auth.sessions import purge_expired
from charlie.models import AuthSession, Role, User, UserRevision
from tests.conftest import sign_in


def test_add_and_list_users(identity_db: Session) -> None:
    users_cli.add_user(identity_db, "priya", " Priya@Customer.EXAMPLE ", Role.admin, "Priya R")
    identity_db.commit()
    [line] = users_cli.list_users(identity_db)
    assert "priya" in line and "admin" in line and "priya@customer.example" in line


def test_add_refuses_duplicates(identity_db: Session) -> None:
    users_cli.add_user(identity_db, "priya", "p@x.example", Role.analyst, None)
    with pytest.raises(SystemExit):
        users_cli.add_user(identity_db, "other", "P@X.example", Role.analyst, None)


def test_deactivate_ends_every_session(
    client: TestClient, users: dict[str, User], identity_db: Session, app_db: Session
) -> None:
    sign_in(client, "user")
    sign_in(TestClient(client.app), "user")  # a second browser
    ended = users_cli.set_active(identity_db, app_db, "user", active=False)
    identity_db.commit()
    app_db.commit()
    assert ended == 2
    assert client.get("/api/me").status_code == 401


def test_unknown_user_is_reported(identity_db: Session) -> None:
    with pytest.raises(SystemExit):
        users_cli.set_active(identity_db, identity_db, "ghost", active=False)


def test_purge_expired_sessions(app_db: Session) -> None:
    now = datetime.now(UTC)
    app_db.add_all(
        [
            AuthSession(
                token_hash="a" * 64, csrf_token="x", user_id=1, expires_at=now - timedelta(hours=1)
            ),
            AuthSession(
                token_hash="b" * 64, csrf_token="x", user_id=1, expires_at=now + timedelta(hours=1)
            ),
        ]
    )
    app_db.commit()
    assert purge_expired(app_db) == 1
    app_db.commit()
    assert [s.token_hash[0] for s in app_db.scalars(select(AuthSession))] == ["b"]


def test_cli_entry_points(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], engines: dict[str, Any]
) -> None:
    from sqlalchemy.orm import sessionmaker

    app_maker = sessionmaker(bind=engines["app"], expire_on_commit=False)
    identity_maker = sessionmaker(bind=engines["identity"], expire_on_commit=False)
    monkeypatch.setattr(users_cli, "get_sessionmaker", lambda: app_maker)
    monkeypatch.setattr(users_cli, "get_identity_sessionmaker", lambda: identity_maker)
    monkeypatch.setattr(maintenance, "get_sessionmaker", lambda: app_maker)
    monkeypatch.setattr(maintenance, "get_engine", lambda: engines["app"])

    users_cli.main(["users", "add", "ops", "ops@mythics.example", "admin"])
    users_cli.main(["users", "role", "ops", "analyst"])
    users_cli.main(["users", "deactivate", "ops"])
    users_cli.main(["users", "activate", "ops"])
    users_cli.main(["users", "list"])
    maintenance.main(["maintenance"])
    out = capsys.readouterr().out
    assert "Added ops (admin)" in out
    assert "ops is now analyst" in out
    assert "ops: deactivated; ended 0 session(s)." in out
    assert "ops@mythics.example" in out
    assert "Purged 0 expired session(s)" in out
    assert "Dropped 0 stale rule-run schema(s)" in out
    # role, deactivate and activate each tell the running API to re-read ops.
    with identity_maker.begin() as db:
        ops = db.scalar(select(User.id).where(User.username == "ops"))
    with app_maker.begin() as db:
        assert db.get(UserRevision, ops).revision == 3  # type: ignore[union-attr]
        db.execute(UserRevision.__table__.delete())

    with identity_maker.begin() as db:
        db.execute(User.__table__.delete())


def test_migrate_refuses_unknown_action() -> None:
    with pytest.raises(SystemExit):
        migrate.main(["migrate", "sideways"])


# ------------------------------------------------------------- pod secrets
def test_rotate_moves_every_password_to_the_first_key(app_db: Session) -> None:
    import base64
    import os

    from charlie import pod_secrets as cli
    from charlie.models import Pod, PodEnv, PodSecret
    from charlie.services.secrets import Keyring, reveal, store

    old = Keyring.parse("v1:" + base64.b64encode(os.urandom(32)).decode())
    pods = [Pod(name=f"P{i}", customer="c", env=PodEnv.uat) for i in range(2)]
    app_db.add_all(pods)
    app_db.flush()
    for pod in pods:
        store(app_db, old, pod, f"pw-{pod.name}", "admin")
    app_db.commit()

    new = Keyring.parse("v2:" + base64.b64encode(os.urandom(32)).decode() + "," + old.spec)
    assert cli.rotate(app_db, new) == 2
    app_db.commit()
    assert {r.key_version for r in app_db.scalars(select(PodSecret))} == {"v2"}
    assert [reveal(new, p) for p in pods] == ["pw-P0", "pw-P1"]
    assert cli.rotate(app_db, new) == 0  # nothing left on an old key


def test_check_names_pods_it_cannot_open_and_nothing_secret(app_db: Session) -> None:
    import base64
    import os

    from charlie import pod_secrets as cli
    from charlie.models import Pod, PodEnv
    from charlie.services.secrets import Keyring, store

    ring = Keyring.parse("v1:" + base64.b64encode(os.urandom(32)).decode())
    good, bad = (
        Pod(name="GOOD", customer="c", env=PodEnv.uat),
        Pod(name="BAD", customer="c", env=PodEnv.uat),
    )
    app_db.add_all([good, bad])
    app_db.flush()
    store(app_db, ring, good, "fine", "admin")
    store(app_db, ring, bad, "hidden-value", "admin")
    assert bad.secret is not None
    bad.secret.key_version = "v7"
    app_db.commit()
    problems = cli.check(app_db, ring)
    assert problems == ["BAD: key v7 is not in POD_SECRET_KEYS"]
    assert "hidden-value" not in " ".join(problems)


def test_migrate_leaves_a_newer_database_alone(
    tmp_path: Any, capsys: pytest.CaptureFixture[str]
) -> None:
    """Rolling back one release runs the older build's migrate against a
    database a newer build already migrated. Migrations are additive for one
    release, so the older code works; migrate must not fail on the revision
    it has never heard of."""
    from sqlalchemy import create_engine, text

    urls: dict[migrate.Tree, str] = {
        "app": f"sqlite:///{tmp_path / 'app.db'}",
        "identity": f"sqlite:///{tmp_path / 'identity.db'}",
    }
    migrate.upgrade(urls)
    engine = create_engine(urls["app"])
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version_app SET version_num = 'z9999'"))

    migrate.upgrade(urls)  # must not raise

    assert "app database is at z9999, newer than this build" in capsys.readouterr().out
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT version_num FROM alembic_version_app")) == "z9999"
    engine.dispose()
