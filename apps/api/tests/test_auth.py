from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import require_roles
from charlie.auth.directory import Account
from charlie.config import Settings
from charlie.models import AuthSession, Role, User
from tests.conftest import sign_in


def test_me_requires_sign_in(client: TestClient) -> None:
    assert client.get("/api/me").status_code == 401


def test_auth_config_lists_active_dev_users(client: TestClient, users: dict[str, User]) -> None:
    body = client.get("/api/auth/config").json()
    assert body["mode"] == "dev"
    assert [u["username"] for u in body["devUsers"]] == ["admin", "user", "acme.customer"]


def test_dev_login_starts_a_session(client: TestClient, users: dict[str, User]) -> None:
    sign_in(client, "user")
    cookie = client.cookies.get("charlie_session")
    assert cookie
    me = client.get("/api/me").json()
    assert me["username"] == "user"
    assert me["role"] == "analyst"
    assert me["theme"] is None


def test_session_cookie_is_http_only_and_lax(client: TestClient, users: dict[str, User]) -> None:
    response = client.post("/api/auth/dev-login", json={"username": "admin"})
    header = response.headers["set-cookie"].lower()
    assert "httponly" in header
    assert "samesite=lax" in header


def test_session_token_is_stored_hashed(
    client: TestClient, users: dict[str, User], app_db: Session
) -> None:
    sign_in(client, "admin")
    token = client.cookies.get("charlie_session")
    stored = app_db.scalars(select(AuthSession.token_hash)).all()
    assert stored and token not in stored


@pytest.mark.parametrize("username", ["nobody", "gone"])
def test_dev_login_refuses_unknown_or_inactive(
    client: TestClient, users: dict[str, User], username: str
) -> None:
    response = client.post("/api/auth/dev-login", json={"username": username})
    assert response.status_code == 401


def test_dev_login_rejects_form_posts(client: TestClient, users: dict[str, User]) -> None:
    # A cross-site HTML form can only send form encodings, never JSON.
    response = client.post("/api/auth/dev-login", data={"username": "admin"})
    assert response.status_code == 422


def test_preferences_need_csrf_token(client: TestClient, users: dict[str, User]) -> None:
    csrf = sign_in(client, "admin")
    assert client.put("/api/me/preferences", json={"theme": "dark"}).status_code == 403
    bad = client.put(
        "/api/me/preferences", json={"theme": "dark"}, headers={"X-CSRF-Token": "nope"}
    )
    assert bad.status_code == 403
    ok = client.put("/api/me/preferences", json={"theme": "dark"}, headers={"X-CSRF-Token": csrf})
    assert ok.status_code == 200
    assert client.get("/api/me").json()["theme"] == "dark"


def test_preferences_can_return_to_system_theme(
    client: TestClient, users: dict[str, User], identity_db: Session
) -> None:
    csrf = sign_in(client, "admin")
    headers = {"X-CSRF-Token": csrf}
    client.put("/api/me/preferences", json={"theme": "light"}, headers=headers)
    client.put("/api/me/preferences", json={"theme": None}, headers=headers)
    identity_db.expire_all()
    admin = identity_db.get(User, users["admin"].id)
    assert admin is not None
    assert admin.theme is None


def test_logout_ends_the_session(client: TestClient, users: dict[str, User]) -> None:
    csrf = sign_in(client, "admin")
    assert client.post("/api/auth/logout").status_code == 403
    assert client.post("/api/auth/logout", headers={"X-CSRF-Token": csrf}).status_code == 204
    assert client.get("/api/me").status_code == 401


def test_expired_session_is_refused(
    client: TestClient, users: dict[str, User], app_db: Session
) -> None:
    sign_in(client, "admin")
    for session in app_db.scalars(select(AuthSession)):
        session.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    app_db.commit()
    assert client.get("/api/me").status_code == 401


def test_deactivated_user_loses_their_session(
    client: TestClient, users: dict[str, User], identity_db: Session
) -> None:
    sign_in(client, "user")
    user = identity_db.get(User, users["user"].id)
    assert user
    user.active = False
    identity_db.commit()
    assert client.get("/api/me").status_code == 401


@pytest.mark.parametrize(
    ("username", "expected"),
    [("admin", 200), ("user", 403), ("acme.customer", 403)],
)
def test_require_roles(
    client: TestClient, users: dict[str, User], username: str, expected: int
) -> None:
    @client.app.get("/api/_admin_only")  # type: ignore[attr-defined, untyped-decorator]
    def admin_only(user: Account = Depends(require_roles(Role.admin))) -> dict[str, str]:
        return {"ok": user.username}

    sign_in(client, username)
    assert client.get("/api/_admin_only").status_code == expected


def test_oidc_mode_hides_dev_login(
    make_client: Callable[[Settings], TestClient], users: dict[str, User]
) -> None:
    client = make_client(
        Settings(
            env="test",
            auth_mode="oidc",
            oidc_issuer="https://idp.example",
            oidc_client_id="charlie",
            oidc_client_secret="secret",
            cookie_secure=False,
        )
    )
    assert client.get("/api/auth/config").json() == {
        "mode": "oidc",
        "devUsers": [],
        "clerkPublishableKey": None,
    }
    assert client.post("/api/auth/dev-login", json={"username": "admin"}).status_code == 404


def test_dev_mode_hides_oidc_routes(client: TestClient) -> None:
    assert client.get("/api/auth/login").status_code == 404
    assert client.get("/api/auth/callback").status_code == 404
