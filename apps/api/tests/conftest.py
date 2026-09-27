"""Test fixtures.

Both schemas are built by running the real Alembic migrations, so every test
run also proves the migrations apply. Set TEST_DATABASE_URL and
TEST_IDENTITY_DATABASE_URL to run against PostgreSQL (CI does); otherwise
two throwaway SQLite files are used.
"""

import os
from collections.abc import Callable, Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from charlie import migrate
from charlie.config import Settings
from charlie.db import get_db, get_identity_db
from charlie.main import create_app
from charlie.models import AppBase, IdentityBase, Role, User


@pytest.fixture(scope="session")
def urls(tmp_path_factory: pytest.TempPathFactory) -> dict[migrate.Tree, str]:
    folder = tmp_path_factory.mktemp("db")
    return {
        "app": os.environ.get("TEST_DATABASE_URL") or f"sqlite:///{folder / 'app.db'}",
        "identity": os.environ.get("TEST_IDENTITY_DATABASE_URL")
        or f"sqlite:///{folder / 'identity.db'}",
    }


@pytest.fixture(scope="session")
def engines(urls: dict[migrate.Tree, str]) -> Iterator[dict[migrate.Tree, Engine]]:
    migrate.downgrade(urls)
    migrate.upgrade(urls)
    built: dict[migrate.Tree, Engine] = {tree: create_engine(url) for tree, url in urls.items()}
    yield built
    for engine in built.values():
        engine.dispose()


def _wipe(engine: Engine, base: type[AppBase] | type[IdentityBase]) -> None:
    with engine.begin() as conn:
        for table in reversed(base.metadata.sorted_tables):
            conn.execute(table.delete())


@pytest.fixture
def app_db(engines: dict[migrate.Tree, Engine]) -> Iterator[Session]:
    with sessionmaker(bind=engines["app"], expire_on_commit=False)() as session:
        yield session
    _wipe(engines["app"], AppBase)


@pytest.fixture
def identity_db(engines: dict[migrate.Tree, Engine]) -> Iterator[Session]:
    with sessionmaker(bind=engines["identity"], expire_on_commit=False)() as session:
        yield session
    _wipe(engines["identity"], IdentityBase)


@pytest.fixture
def settings() -> Settings:
    # No user cache by default, so tests see identity changes at once;
    # test_directory.py covers the cache itself.
    return Settings(env="test", auth_mode="dev", cookie_secure=False, user_cache_seconds=0)


def _scope(maker: sessionmaker[Session], opened: list[Session]) -> Callable[[], Iterator[Session]]:
    def dependency() -> Iterator[Session]:
        session = maker()
        opened.append(session)
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    return dependency


@pytest.fixture
def make_client(
    engines: dict[migrate.Tree, Engine], app_db: Session, identity_db: Session
) -> Iterator[Callable[[Settings], TestClient]]:
    opened: list[Session] = []

    def build(settings: Settings) -> TestClient:
        app: FastAPI = create_app(settings)
        app.dependency_overrides[get_db] = _scope(
            sessionmaker(bind=engines["app"], expire_on_commit=False), opened
        )
        app.dependency_overrides[get_identity_db] = _scope(
            sessionmaker(bind=engines["identity"], expire_on_commit=False), opened
        )
        return TestClient(app)

    yield build
    # A request that crashed may not have finalised its session yet; release
    # every one now so SQLite's lock can't leak into the next test's teardown.
    for session in opened:
        session.rollback()
        session.close()


@pytest.fixture
def client(make_client: Callable[[Settings], TestClient], settings: Settings) -> TestClient:
    return make_client(settings)


@pytest.fixture
def users(identity_db: Session) -> dict[str, User]:
    people = {
        "admin": User(username="admin", display_name="admin", role=Role.admin),
        "user": User(username="user", display_name="user", role=Role.analyst),
        "acme.customer": User(
            username="acme.customer", display_name="acme.customer", role=Role.customer
        ),
        "gone": User(username="gone", display_name="gone", role=Role.analyst, active=False),
    }
    identity_db.add_all(people.values())
    identity_db.commit()
    return people


def sign_in(client: TestClient, username: str) -> str:
    """Signs in through dev login and returns the session's CSRF token."""
    response = client.post("/api/auth/dev-login", json={"username": username})
    assert response.status_code == 200, response.text
    token: str = response.json()["csrfToken"]
    return token
