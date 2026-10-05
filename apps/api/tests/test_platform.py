"""Health, headers, configuration guards and seeding."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import Role, User
from charlie.seed import seed_users

REPO_ROOT = Path(__file__).resolve().parents[3]


def test_health(client: TestClient) -> None:
    assert client.get("/api/health").json() == {"status": "ok"}
    assert client.get("/api/health/ready").json() == {"status": "ok"}
    assert client.get("/api/health/identity").json() == {"status": "ok"}


# A real-shaped keyring (32 zero bytes), as deploy.sh would write one.
PROD_KEYS = "v1:" + "A" * 43 + "="


def test_openapi_is_hidden_outside_local() -> None:
    from charlie.main import create_app

    prod = Settings(
        env="prod",
        auth_mode="oidc",
        oidc_issuer="https://idp",
        oidc_client_id="c",
        oidc_client_secret="s",
        session_secret="x" * 40,
        database_url="postgresql+psycopg://charlie:strong@db/charlie",
        identity_database_url="postgresql+psycopg://id:strong@neon/identity",
        sandbox_password="a1b2c3d4e5f6a1b2c3d4e5f6",
        pod_secret_keys=PROD_KEYS,
    )
    client = TestClient(create_app(prod))
    assert client.get("/api/openapi.json").status_code == 404
    assert client.get("/api/docs").status_code == 404
    assert "max-age" in client.get("/api/health").headers["strict-transport-security"]


def test_security_headers(client: TestClient) -> None:
    headers = client.get("/api/health").headers
    assert headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["cache-control"] == "no-store"
    assert "strict-transport-security" not in headers  # local only


@pytest.mark.parametrize(
    "overrides",
    [
        {"env": "prod", "auth_mode": "dev"},
        {"env": "staging", "auth_mode": "oidc", "session_secret": "change-me-local-only"},
        {"env": "dev", "auth_mode": "oidc", "session_secret": "x" * 40, "cookie_secure": False},
        {"env": "local", "auth_mode": "oidc"},
        {"env": "prod", "auth_mode": "oidc", "session_secret": "x" * 40},
        {
            "env": "prod",
            "auth_mode": "oidc",
            "session_secret": "x" * 40,
            "database_url": "postgresql+psycopg://charlie:strong@db/charlie",
            "identity_database_url": "postgresql+psycopg://id:strong@neon/identity",
        },  # the local sandbox password
        {"env": "local", "sandbox_password": "it's"},  # can't go into ALTER ROLE safely
    ],
)
def test_unsafe_configuration_is_refused(overrides: dict[str, object]) -> None:
    oidc = {"oidc_issuer": "https://idp", "oidc_client_id": "c", "oidc_client_secret": "s"}
    if overrides.get("env") == "local" and overrides.get("auth_mode") == "oidc":
        oidc = {}
    with pytest.raises(ValidationError):
        Settings(**{**oidc, **overrides})  # type: ignore[arg-type]


def test_production_configuration_is_accepted() -> None:
    settings = Settings(
        env="prod",
        auth_mode="oidc",
        oidc_issuer="https://idp",
        oidc_client_id="c",
        oidc_client_secret="s",
        session_secret="x" * 40,
        database_url="postgresql+psycopg://charlie:strong@db/charlie",
        identity_database_url="postgresql+psycopg://id:strong@neon/identity",
        sandbox_password="a1b2c3d4e5f6a1b2c3d4e5f6",
        pod_secret_keys=PROD_KEYS,
    )
    assert not settings.is_local


def test_seed_users_is_idempotent(identity_db: Session) -> None:
    accounts = json.loads((REPO_ROOT / "mockup/data/seed.json").read_text(encoding="utf-8"))
    seed_users(identity_db, accounts["users"])
    seed_users(identity_db, accounts["users"])
    identity_db.commit()
    people = {u.username: u for u in identity_db.scalars(select(User))}
    assert len(people) == len(accounts["users"])
    assert people["admin"].role is Role.admin
    assert people["user"].role is Role.analyst
    assert people["acme.customer"].role is Role.customer
    assert people["admin"].email == "admin@charlie.local"


def test_timestamps_leave_the_api_in_utc() -> None:
    from datetime import datetime

    from charlie.schemas.journey import FileOut

    naive = FileOut(
        file_name="x", size=1, uploaded_by="a", uploaded_at=datetime(2026, 9, 28, 6, 41)
    )
    assert naive.model_dump(mode="json", by_alias=True)["uploadedAt"] == "2026-09-28T06:41:00Z"
