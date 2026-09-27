"""Test fixtures.

The schema is built by running the real Alembic migrations, so every test run
also proves the migrations apply. Set TEST_DATABASE_URL to run against
PostgreSQL (CI does); otherwise a throwaway SQLite file is used.
"""

import os
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import Settings
from charlie.db import get_db
from charlie.main import create_app
from charlie.models import Base, Role, User

API_ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session")
def engine(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Engine]:
    url = os.environ.get("TEST_DATABASE_URL") or (
        f"sqlite:///{tmp_path_factory.mktemp('db') / 'test.db'}"
    )
    config = Config(str(API_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(API_ROOT / "migrations"))
    config.set_main_option("sqlalchemy.url", url)
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    engine = create_engine(url)
    yield engine
    engine.dispose()


@pytest.fixture
def db(engine: Engine) -> Iterator[Session]:
    maker = sessionmaker(bind=engine, expire_on_commit=False)
    with maker() as session:
        yield session
    with engine.begin() as conn:
        for table in reversed(Base.metadata.sorted_tables):
            conn.execute(table.delete())


@pytest.fixture
def settings() -> Settings:
    return Settings(env="test", auth_mode="dev", cookie_secure=False)


@pytest.fixture
def make_client(engine: Engine, db: Session) -> Callable[[Settings], TestClient]:
    def build(settings: Settings) -> TestClient:
        app: FastAPI = create_app(settings)
        maker = sessionmaker(bind=engine, expire_on_commit=False)

        def test_db() -> Iterator[Session]:
            session = maker()
            try:
                yield session
                session.commit()
            except Exception:
                session.rollback()
                raise
            finally:
                session.close()

        app.dependency_overrides[get_db] = test_db
        return TestClient(app)

    return build


@pytest.fixture
def client(make_client: Callable[[Settings], TestClient], settings: Settings) -> TestClient:
    return make_client(settings)


@pytest.fixture
def users(db: Session) -> dict[str, User]:
    people = {
        "admin": User(username="admin", display_name="admin", role=Role.admin),
        "user": User(username="user", display_name="user", role=Role.analyst),
        "acme.customer": User(
            username="acme.customer", display_name="acme.customer", role=Role.customer
        ),
        "gone": User(username="gone", display_name="gone", role=Role.analyst, active=False),
    }
    db.add_all(people.values())
    db.commit()
    return people


def sign_in(client: TestClient, username: str) -> str:
    """Signs in through dev login and returns the session's CSRF token."""
    response = client.post("/api/auth/dev-login", json={"username": username})
    assert response.status_code == 200, response.text
    token: str = response.json()["csrfToken"]
    return token
