"""The SSO callback: linking IdP identities to provisioned users."""

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from charlie.auth import oidc
from charlie.config import Settings
from charlie.models import Role, User

SETTINGS = Settings(
    env="test",
    auth_mode="oidc",
    oidc_issuer="https://idp.example",
    oidc_client_id="charlie",
    oidc_client_secret="secret",
    cookie_secure=False,
    user_cache_seconds=0,
    web_origin="http://web.test",
)


class FakeClient:
    def __init__(self, userinfo: dict[str, Any]) -> None:
        self.userinfo = userinfo

    async def authorize_access_token(self, request: Any) -> dict[str, Any]:
        return {"userinfo": self.userinfo}


class FakeOAuth:
    def __init__(self, userinfo: dict[str, Any]) -> None:
        self.client = FakeClient(userinfo)

    def create_client(self, name: str) -> FakeClient:
        return self.client


@pytest.fixture
def idp(monkeypatch: pytest.MonkeyPatch) -> Callable[[dict[str, Any]], None]:
    def returns(userinfo: dict[str, Any]) -> None:
        monkeypatch.setattr(oidc, "_oauth", FakeOAuth(userinfo))

    return returns


@pytest.fixture
def oidc_client(make_client: Callable[[Settings], TestClient]) -> TestClient:
    return make_client(SETTINGS)


@pytest.fixture
def provisioned(identity_db: Session) -> User:
    user = User(
        username="priya", display_name="Priya", email="priya@customer.example", role=Role.analyst
    )
    identity_db.add(user)
    identity_db.commit()
    return user


def callback(client: TestClient) -> Any:
    return client.get("/api/auth/callback", follow_redirects=False)


def test_first_sign_in_links_by_email(
    oidc_client: TestClient, idp: Callable[..., None], provisioned: User, identity_db: Session
) -> None:
    idp({"sub": "abc-123", "email": "Priya@Customer.example", "email_verified": True})
    response = callback(oidc_client)
    assert response.status_code == 303
    assert response.headers["location"] == "http://web.test/"
    assert oidc_client.get("/api/me").json()["username"] == "priya"
    identity_db.refresh(provisioned)
    assert provisioned.idp_subject == "abc-123"


def test_later_sign_in_matches_subject(
    oidc_client: TestClient, idp: Callable[..., None], provisioned: User, identity_db: Session
) -> None:
    provisioned.idp_subject = "abc-123"
    identity_db.commit()
    idp({"sub": "abc-123", "email": "changed@elsewhere.example"})
    assert callback(oidc_client).headers["location"] == "http://web.test/"


def test_unverified_email_is_not_linked(
    oidc_client: TestClient, idp: Callable[..., None], provisioned: User
) -> None:
    idp({"sub": "abc-123", "email": "priya@customer.example", "email_verified": False})
    assert "not_provisioned" in callback(oidc_client).headers["location"]


def test_unknown_person_is_turned_away(
    oidc_client: TestClient, idp: Callable[..., None], provisioned: User
) -> None:
    idp({"sub": "zzz", "email": "stranger@example.com"})
    response = callback(oidc_client)
    assert response.headers["location"] == "http://web.test/login?error=not_provisioned"
    assert oidc_client.get("/api/me").status_code == 401
