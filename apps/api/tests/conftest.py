"""Test fixtures.

Both schemas are built by running the real Alembic migrations, so every test
run also proves the migrations apply. Set TEST_DATABASE_URL and
TEST_IDENTITY_DATABASE_URL to run against PostgreSQL (CI does); otherwise
two throwaway SQLite files are used.
"""

import io
import json
import os
from collections.abc import Callable, Iterator
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from charlie import migrate
from charlie.config import Settings
from charlie.db import enforce_foreign_keys, get_db, get_identity_db
from charlie.main import create_app
from charlie.models import AppBase, IdentityBase, Role, User
from charlie.seed import seed_core, seed_users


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
    built: dict[migrate.Tree, Engine] = {
        tree: enforce_foreign_keys(create_engine(url)) for tree, url in urls.items()
    }
    yield built
    for engine in built.values():
        engine.dispose()


def _wipe(engine: Engine, base: type[AppBase] | type[IdentityBase]) -> None:
    with engine.begin() as conn:
        # A row pointing at another row of its own table - a component nested
        # inside a component - is not ordered by `sorted_tables`, which sorts
        # tables and not rows. Emptying the table in one statement then trips
        # its own foreign key. Letting go of the parents first costs one
        # statement and keeps the wipe a wipe.
        for table in base.metadata.sorted_tables:
            for column in table.columns:
                if any(fk.column.table is table for fk in column.foreign_keys):
                    conn.execute(table.update().values({column: None}))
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


@pytest.fixture(scope="session", autouse=True)
def _sealed_settings() -> Iterator[None]:
    """`Settings` reads nothing but its own defaults and each test's kwargs.

    Every test builds a `Settings` naming only the fields it cares about, and
    pydantic-settings fills the rest from `apps/api/.env` and the process
    environment. A developer who has followed the README and copied
    `.env.example` therefore runs a different configuration than CI does: the
    production-guard tests failed on COOKIE_SECURE before reaching the field
    they were written for, and nothing said why. Sealed for the whole session,
    so a `.env` beside the code is for running the server and not for the
    tests of what the server refuses.
    """
    env_file = Settings.model_config.get("env_file")
    leaked = {
        name: value
        for name, value in os.environ.items()
        if name.lower() in Settings.model_fields and name.upper() == name
    }
    Settings.model_config["env_file"] = None
    for name in leaked:
        del os.environ[name]
    try:
        yield
    finally:
        Settings.model_config["env_file"] = env_file
        os.environ.update(leaked)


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


# ------------------------------------------ the mockup's seed, and logins
SEED = json.loads(
    (Path(__file__).resolve().parents[3] / "mockup/data/seed.json").read_text(encoding="utf-8")
)


@pytest.fixture
def seeded(app_db: Session, identity_db: Session) -> None:
    seed_users(identity_db, SEED["users"])
    identity_db.commit()
    assert seed_core(app_db, identity_db, SEED)
    app_db.commit()


class Api:
    """A signed-in client that sends the CSRF token on every change."""

    def __init__(self, client: TestClient, csrf: str) -> None:
        self.client, self.csrf = client, csrf

    def get(self, path: str) -> Any:
        return self.client.get(path)

    def send(self, method: str, path: str, body: Any = None) -> Any:
        return self.client.request(method, path, json=body, headers={"X-CSRF-Token": self.csrf})


@pytest.fixture
def login(
    make_client: Callable[[Settings], TestClient], settings: Settings, seeded: None
) -> Iterator[Callable[[str], Api]]:
    def as_user(username: str) -> Api:
        client = make_client(settings)
        return Api(client, sign_in(client, username))

    yield as_user


@pytest.fixture
def maker(engines: dict[migrate.Tree, Engine]) -> sessionmaker[Session]:
    """A sessionmaker for code that opens its own sessions, as the worker does."""
    return sessionmaker(bind=engines["app"], expire_on_commit=False)


# ------------------------------------------- Customer Data workbooks and ids
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def xlsx(sheets: dict[str, list[list[Any]]]) -> bytes:
    book = Workbook()
    book.remove(book.active)  # type: ignore[arg-type]
    for name, rows in sheets.items():
        ws = book.create_sheet(name)
        for row in rows:
            ws.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


PERSON_ROWS: list[list[Any]] = [
    [
        "PersonNumber",
        "LastName",
        "FirstName",
        "EffectiveStartDate",
        "LegislationCode",
        "NameType",
    ],
    ["100023", "Whitfield", "Marta", datetime(2024, 1, 15), "GB", "GLOBAL"],
    ["100024", "Ndiaye", "Ibrahim", "2024/02/01", "GB", "GLOBAL"],
]


def worker_workbook() -> bytes:
    return xlsx({"PersonName": PERSON_ROWS, "Assignment": [["AssignmentNumber"], ["E100023"]]})


class Ctx:
    """The ACME UAT Migration workspace and ids inside it."""

    def __init__(self, admin: Api) -> None:
        self.workspace = admin.get("/api/workspaces").json()[0]
        catalog = admin.get("/api/catalog").json()
        self.worker = catalog[0]["businessObjects"][0]
        comps = {c["name"]: c for c in self.worker["components"]}
        self.person = comps["PersonName"]["id"]
        self.assignment = comps["Assignment"]["id"]
        self.relationship = comps["Work Relationship"]["id"]
        self.base = f"/api/workspaces/{self.workspace['id']}"


@pytest.fixture
def ctx(login: Callable[[str], Api]) -> Ctx:
    return Ctx(login("admin"))


def upload(api: Api, path: str, data: bytes, name: str) -> Any:
    return api.client.request(
        "POST" if path.endswith(("workbook", "preview")) else "PUT",
        path,
        files={"file": (name, data, XLSX)},
        headers={"X-CSRF-Token": api.csrf},
    )


def state_of(journey: dict[str, Any], component_id: int) -> dict[str, Any]:
    return next(c for c in journey["components"] if c["componentId"] == component_id)
