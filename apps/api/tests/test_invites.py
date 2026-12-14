"""Inviting somebody: adding them here is what lets them into Clerk.

An administrator used to add a person in charlie and that was all: nothing
reached Clerk, so the person met Clerk's own sign-up form and filled in by
hand what had just been typed here. These cover the half that was missing.
"""

import time
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from joserfc import jwt
from joserfc.jwk import KeySet, RSAKey
from joserfc.jws import JWSRegistry
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth import clerk
from charlie.auth.clerk import ClerkProfile, Invitation, InviteError
from charlie.config import Settings
from charlie.models import User

PK = "pk_test_YWxpdmUtZGVlci01NTUyLmNsZXJrLmFjY291bnRzLmRldiQ"

ISSUER = "https://alive-deer-5552.clerk.accounts.dev"
KEY = RSAKey.generate_key(2048, parameters={"kid": "k1"})
ADMIN_EMAIL = "admin@mythics.example"


def admin_token() -> str:
    now = int(time.time())
    return jwt.encode(
        {"alg": "RS256", "kid": KEY.kid, "typ": "JWT"},
        {"iss": ISSUER, "sub": "user_admin", "iat": now, "nbf": now, "exp": now + 60},
        KEY,
        registry=JWSRegistry(strict_check_header=False),
    )


CLERK = Settings(
    env="test",
    auth_mode="clerk",
    clerk_publishable_key=PK,
    clerk_secret_key="sk_test_secret",
    cookie_secure=False,
    user_cache_seconds=0,
    web_origin="https://ai.smarterp.example",
)


class FakeClerk:
    """Clerk's invitation endpoints, without Clerk."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, str, dict[str, Any]]] = []
        self.revoked: list[str] = []
        self.refuse: InviteError | None = None
        self.next_id = 1

    def invite(self, email: str, redirect_url: str, metadata: dict[str, Any]) -> Invitation:
        if self.refuse is not None:
            raise self.refuse
        self.sent.append((email, redirect_url, metadata))
        invitation_id = f"inv_{self.next_id}"
        self.next_id += 1
        return Invitation(id=invitation_id, email=email, status="pending", url=None)

    def revoke(self, invitation_id: str) -> None:
        self.revoked.append(invitation_id)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeClerk:
    instance = FakeClerk()
    # Only the users router's invitations are faked; signing in still goes
    # through the real verifier, so these exercise the whole path.
    monkeypatch.setattr("charlie.routers.users.get_clerk", lambda settings: instance)
    return instance


@pytest.fixture
def admin(
    make_client: Callable[[Settings], TestClient],
    seeded: None,
    identity_db: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[[], tuple[TestClient, str]]:
    """The seeded administrator, signed in the way this console really does.

    Dev login is refused when AUTH_MODE=clerk, so these go in through Clerk
    like everybody else: a token this test signed, and a profile carrying the
    administrator's own address so the sign-in links their existing row.
    """

    def signed_in() -> tuple[TestClient, str]:
        person = identity_db.scalar(select(User).where(User.username == "admin"))
        assert person is not None
        person.email = ADMIN_EMAIL
        identity_db.commit()

        verifier = clerk.Clerk(CLERK)
        monkeypatch.setattr(verifier, "_key_set", lambda refresh=False: KeySet([KEY]))
        monkeypatch.setattr(
            verifier,
            "profile",
            lambda subject: ClerkProfile(
                subject=subject,
                email=ADMIN_EMAIL,
                email_verified=True,
                display_name="Admin",
            ),
        )
        monkeypatch.setattr(clerk, "_clerk", verifier)

        client = make_client(CLERK)
        response = client.post(
            "/api/auth/clerk", headers={"Authorization": f"Bearer {admin_token()}"}
        )
        assert response.status_code == 200, response.text
        return client, response.json()["csrfToken"]

    return signed_in


def add(client: TestClient, csrf: str, **changes: Any) -> Any:
    body: dict[str, Any] = {
        "username": "new.analyst",
        "email": "New.Analyst@Customer.Example",
        "role": "analyst",
    }
    body.update(changes)
    return client.post("/api/users", json=body, headers={"X-CSRF-Token": csrf})


def test_adding_somebody_invites_the_address_that_was_typed(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]]
) -> None:
    client, csrf = admin()
    response = add(client, csrf)
    assert response.status_code == 201, response.text
    assert response.json()["invited"] is True

    # The address an administrator entered is the address Clerk invites -
    # lower-cased on the way in, as every email here is.
    ((email, redirect, metadata),) = fake.sent
    assert email == "new.analyst@customer.example"
    # Clerk sends them to charlie's own accept page, not the account portal.
    assert redirect == "https://ai.smarterp.example/accept"
    # The metadata ties the Clerk account back to the row that asked for it.
    assert metadata["charlie_username"] == "new.analyst"
    assert metadata["role"] == "analyst"


def test_the_row_remembers_which_invitation_let_them_in(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]], identity_db: Session
) -> None:
    client, csrf = admin()
    assert add(client, csrf).status_code == 201
    user = identity_db.scalar(select(User).where(User.username == "new.analyst"))
    assert user is not None
    assert user.invite_id == "inv_1"
    assert user.invited_at is not None


def test_an_address_clerk_already_knows_is_said_plainly(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]]
) -> None:
    fake.refuse = InviteError("Clerk already has that address", already=True)
    client, csrf = admin()
    response = add(client, csrf)
    assert response.status_code == 409
    # The message names what to do about it, because only Clerk can be fixed.
    assert "Delete it in Clerk" in response.json()["detail"]


def test_a_person_clerk_refuses_is_not_left_behind_in_charlie(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]]
) -> None:
    """A row nobody can ever sign in to is worse than no row at all."""
    fake.refuse = InviteError("Clerk is rate-limiting invitations")
    client, csrf = admin()
    assert add(client, csrf).status_code == 409

    fake.refuse = None
    assert add(client, csrf).status_code == 201, "the username was not left taken"


def test_the_invitation_can_be_sent_again(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]]
) -> None:
    client, csrf = admin()
    user_id = add(client, csrf).json()["id"]
    again = client.post(f"/api/users/{user_id}/invite", headers={"X-CSRF-Token": csrf})
    assert again.status_code == 200, again.text
    # The first link is withdrawn: two live ways into one account is one too many.
    assert fake.revoked == ["inv_1"]
    assert len(fake.sent) == 2
    assert again.json()["invited"] is True


def test_somebody_who_has_already_signed_in_is_not_invited_again(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]], identity_db: Session
) -> None:
    client, csrf = admin()
    user_id = add(client, csrf).json()["id"]
    user = identity_db.get(User, user_id)
    assert user is not None
    user.idp_subject = "user_abc"
    identity_db.commit()

    response = client.post(f"/api/users/{user_id}/invite", headers={"X-CSRF-Token": csrf})
    assert response.status_code == 409
    assert "already signed in" in response.json()["detail"]


def test_deleting_somebody_takes_their_unused_invitation_with_them(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]]
) -> None:
    client, csrf = admin()
    user_id = add(client, csrf).json()["id"]
    assert client.delete(f"/api/users/{user_id}", headers={"X-CSRF-Token": csrf}).status_code == 204
    assert fake.revoked == ["inv_1"], "the link in their mailbox stops working"


def test_clerk_being_down_does_not_block_a_delete(
    fake: FakeClerk, admin: Callable[[], tuple[TestClient, str]], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The account is going either way; a dead link at Clerk is the smaller harm."""
    client, csrf = admin()
    user_id = add(client, csrf).json()["id"]

    def explodes(invitation_id: str) -> None:
        raise InviteError("Clerk is unreachable")

    monkeypatch.setattr(fake, "revoke", explodes)
    assert client.delete(f"/api/users/{user_id}", headers={"X-CSRF-Token": csrf}).status_code == 204


def test_a_console_without_clerk_invites_nobody(
    fake: FakeClerk, login: Callable[[str], Any]
) -> None:
    """Dev and SSO sign-ins have no Clerk; this is simply not their flow."""
    api = login("admin")
    response = api.send(
        "POST",
        "/api/users",
        {"username": "new.analyst", "email": "new.analyst@customer.example", "role": "analyst"},
    )
    assert response.status_code == 201, response.text
    assert response.json()["invited"] is False
    assert fake.sent == []

    user_id = response.json()["id"]
    again = api.send("POST", f"/api/users/{user_id}/invite")
    assert again.status_code == 409
    assert "need Clerk" in again.json()["detail"]
