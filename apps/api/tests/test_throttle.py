"""Sign-in is rate limited per client address (plan §6)."""

from collections.abc import Callable
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from charlie.config import Settings
from charlie.services import throttle


def settings(limit: int = 3) -> Settings:
    return Settings(
        env="test", auth_mode="dev", cookie_secure=False, login_attempts_per_window=limit
    )


def attempt(client: TestClient, who: str = "admin") -> int:
    return client.post("/api/auth/dev-login", json={"username": who}).status_code


def test_too_many_sign_ins_from_one_address_wait(
    make_client: Callable[[Settings], TestClient], users: object
) -> None:
    client = make_client(settings())
    assert [attempt(client) for _ in range(3)] == [200, 200, 200]
    refused = client.post("/api/auth/dev-login", json={"username": "admin"})
    assert refused.status_code == 429
    assert int(refused.headers["retry-after"]) > 0
    assert refused.json()["detail"] == "Too many sign-in attempts. Try again in a few minutes."


def test_failed_attempts_count_too(
    make_client: Callable[[Settings], TestClient], users: object
) -> None:
    client = make_client(settings())
    assert [attempt(client, "nobody") for _ in range(3)] == [401, 401, 401]
    assert attempt(client) == 429


def test_the_window_passes(
    make_client: Callable[[Settings], TestClient], users: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = make_client(settings(limit=1))
    assert attempt(client) == 200
    assert attempt(client) == 429
    later = throttle.now() + timedelta(seconds=Settings().login_window_seconds + 1)
    monkeypatch.setattr(throttle, "now", lambda: later)
    assert attempt(client) == 200
