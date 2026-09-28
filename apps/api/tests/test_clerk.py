"""Clerk sign-in: token checks, and keeping the Neon users table in step."""

import base64
import json
import time
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from joserfc import jwt
from joserfc.jwk import KeySet, RSAKey
from joserfc.jws import JWSRegistry
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth import clerk
from charlie.auth.clerk import ClerkError, ClerkProfile, frontend_api_host, profile_from
from charlie.config import Settings
from charlie.models import Role, User

PK = "pk_test_YWxpdmUtZGVlci01NTUyLmNsZXJrLmFjY291bnRzLmRldiQ"
ISSUER = "https://alive-deer-5552.clerk.accounts.dev"
KEY = RSAKey.generate_key(2048, parameters={"kid": "k1"})

SETTINGS = Settings(
    env="test",
    auth_mode="clerk",
    clerk_publishable_key=PK,
    clerk_secret_key="sk_test_secret",
    cookie_secure=False,
    user_cache_seconds=0,
    web_origin="https://ai.smarterp.example/charlie",
)


def token(key: RSAKey = KEY, **claims: Any) -> str:
    now = int(time.time())
    body = {"iss": ISSUER, "sub": "user_1", "iat": now, "nbf": now, "exp": now + 60}
    body.update(claims)
    # The header fields real Clerk session tokens carry.
    header = {"alg": "RS256", "kid": key.kid, "typ": "JWT", "cat": "cl_B7d4PD111AAA", "oiat": now}
    return jwt.encode(header, body, key, registry=JWSRegistry(strict_check_header=False))


@pytest.fixture
def verifier(monkeypatch: pytest.MonkeyPatch) -> clerk.Clerk:
    instance = clerk.Clerk(SETTINGS)
    monkeypatch.setattr(instance, "_key_set", lambda refresh=False: KeySet([KEY]))
    return instance


@pytest.fixture
def signs_in_as(
    monkeypatch: pytest.MonkeyPatch, verifier: clerk.Clerk
) -> Callable[[ClerkProfile], None]:
    def returns(profile: ClerkProfile) -> None:
        monkeypatch.setattr(verifier, "profile", lambda subject: profile)
        monkeypatch.setattr(clerk, "_clerk", verifier)

    return returns


@pytest.fixture
def clerk_client(make_client: Callable[[Settings], TestClient]) -> TestClient:
    return make_client(SETTINGS)


def sign_in(client: TestClient, sub: str = "user_1") -> Any:
    return client.post("/api/auth/clerk", headers={"Authorization": f"Bearer {token(sub=sub)}"})


def priya(**changes: Any) -> ClerkProfile:
    fields: dict[str, Any] = {
        "subject": "user_1",
        "email": "priya@customer.example",
        "email_verified": True,
        "display_name": "Priya Raman",
    }
    return ClerkProfile(**{**fields, **changes})


def test_publishable_key_names_the_instance() -> None:
    assert frontend_api_host(PK) == "alive-deer-5552.clerk.accounts.dev"
    with pytest.raises(ValueError):
        frontend_api_host("sk_test_nope")


def test_keys_from_different_instances_are_refused() -> None:
    with pytest.raises(ValidationError):
        Settings(
            env="test", auth_mode="clerk", clerk_publishable_key=PK, clerk_secret_key="sk_live_x"
        )
    with pytest.raises(ValidationError):
        Settings(env="test", auth_mode="clerk", clerk_publishable_key=PK)


def test_valid_token_gives_the_clerk_user(verifier: clerk.Clerk) -> None:
    assert verifier.verify(token(azp="https://ai.smarterp.example")) == "user_1"


def test_behind_a_proxy_the_proxy_is_also_a_valid_issuer(monkeypatch: pytest.MonkeyPatch) -> None:
    proxied = clerk.Clerk(
        SETTINGS.model_copy(update={"clerk_proxy_url": "https://ai.smarterp.example/__clerk/"})
    )
    monkeypatch.setattr(proxied, "_key_set", lambda refresh=False: KeySet([KEY]))
    assert proxied.verify(token(iss="https://ai.smarterp.example/__clerk")) == "user_1"
    assert proxied.verify(token()) == "user_1"


@pytest.mark.parametrize(
    "bad",
    [
        {"iss": "https://someone-else.clerk.accounts.dev"},
        {"exp": 1},
        {"azp": "https://evil.example"},
        {"key": RSAKey.generate_key(2048, parameters={"kid": "k1"})},
    ],
)
def test_bad_tokens_are_refused(verifier: clerk.Clerk, bad: dict[str, Any]) -> None:
    with pytest.raises(ClerkError):
        verifier.verify(token(**bad))


def test_unsigned_tokens_are_refused(verifier: clerk.Clerk) -> None:
    def part(data: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    now = int(time.time())
    claims = {"iss": ISSUER, "sub": "user_1", "iat": now, "nbf": now, "exp": now + 60}
    unsigned = f"{part({'alg': 'none', 'kid': 'k1'})}.{part(claims)}."
    with pytest.raises(ClerkError):
        verifier.verify(unsigned)


def test_profile_uses_the_primary_verified_email() -> None:
    profile = profile_from(
        {
            "id": "user_1",
            "first_name": "Priya",
            "last_name": "Raman",
            "primary_email_address_id": "e2",
            "email_addresses": [
                {
                    "id": "e1",
                    "email_address": "old@x.example",
                    "verification": {"status": "verified"},
                },
                {
                    "id": "e2",
                    "email_address": "Priya@Customer.example",
                    "verification": {"status": "verified"},
                },
            ],
        }
    )
    assert profile == priya()


def test_first_sign_in_links_an_account_added_by_email(
    clerk_client: TestClient, signs_in_as: Callable[..., None], identity_db: Session
) -> None:
    added = User(
        username="priya", display_name="P", email="priya@customer.example", role=Role.analyst
    )
    identity_db.add(added)
    identity_db.commit()
    signs_in_as(priya())

    response = sign_in(clerk_client)
    assert response.status_code == 200
    assert response.json()["role"] == "analyst"
    assert clerk_client.get("/api/me").json()["username"] == "priya"
    identity_db.refresh(added)
    assert (added.idp_subject, added.display_name) == ("user_1", "Priya Raman")


def test_a_stranger_is_recorded_but_waits_for_approval(
    clerk_client: TestClient, signs_in_as: Callable[..., None], identity_db: Session
) -> None:
    signs_in_as(priya(email="new.person@example.com", display_name="New Person"))

    response = sign_in(clerk_client)
    assert response.status_code == 403
    assert "waiting for an administrator" in response.json()["detail"]
    assert clerk_client.get("/api/me").status_code == 401

    user = identity_db.scalar(select(User).where(User.idp_subject == "user_1"))
    assert user is not None
    assert (user.username, user.email, user.role, user.active) == (
        "new.person",
        "new.person@example.com",
        Role.customer,
        False,
    )


def test_once_approved_they_come_in_and_details_stay_current(
    clerk_client: TestClient, signs_in_as: Callable[..., None], identity_db: Session
) -> None:
    signs_in_as(priya())
    assert sign_in(clerk_client).status_code == 403
    user = identity_db.scalar(select(User).where(User.idp_subject == "user_1"))
    assert user is not None
    user.active, user.role = True, Role.admin
    identity_db.commit()

    signs_in_as(priya(email="priya@new-domain.example", display_name="Priya R."))
    assert sign_in(clerk_client).json()["role"] == "admin"
    identity_db.refresh(user)
    assert (user.email, user.display_name) == ("priya@new-domain.example", "Priya R.")


def test_unverified_email_links_nothing(
    clerk_client: TestClient, signs_in_as: Callable[..., None], identity_db: Session
) -> None:
    added = User(
        username="priya", display_name="P", email="priya@customer.example", role=Role.admin
    )
    identity_db.add(added)
    identity_db.commit()
    signs_in_as(priya(email_verified=False))

    assert sign_in(clerk_client).status_code == 403
    identity_db.refresh(added)
    assert added.idp_subject is None


def test_clerk_login_needs_a_token_and_clerk_mode(
    clerk_client: TestClient, client: TestClient
) -> None:
    assert clerk_client.post("/api/auth/clerk").status_code == 401
    assert clerk_client.get("/api/auth/config").json() == {
        "mode": "clerk",
        "devUsers": [],
        "clerkPublishableKey": PK,
    }
    assert client.post("/api/auth/clerk").status_code == 404
