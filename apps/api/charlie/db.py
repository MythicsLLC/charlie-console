"""The two database engines and their per-request session dependencies.

`get_db` is the server's own PostgreSQL; `get_identity_db` is Neon. Sessions
open their connection lazily, so a request that never reads identity data
(the user cache hit, the common case) never touches Neon.
"""

from collections.abc import Iterator
from functools import lru_cache
from typing import Any

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import get_settings


def enforce_foreign_keys(engine: Engine) -> Engine:
    """SQLite (tests, local runs) ignores foreign keys unless each connection
    turns them on. Without this, deleting a workspace would leave its rows
    behind, and SQLite's reuse of row ids would hand them to the next one.
    PostgreSQL always enforces them."""
    if engine.dialect.name == "sqlite":

        @event.listens_for(engine, "connect")
        def _on(dbapi_connection: Any, _record: Any) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

    return engine


def make_engine(url: str, *, remote: bool = False) -> Engine:
    kwargs: dict[str, Any] = {"pool_pre_ping": True}
    if url.startswith("sqlite"):
        # Local runs: wait for a busy writer rather than fail at once.
        kwargs["connect_args"] = {"timeout": 15}
    if remote and url.startswith("postgresql+psycopg"):
        # Neon suspends idle computes and its pooler runs PgBouncer in
        # transaction mode: recycle connections before they go stale, and
        # never use server-side prepared statements.
        kwargs.update(
            pool_recycle=240,
            pool_size=3,
            max_overflow=2,
            connect_args={"prepare_threshold": None, "connect_timeout": 10},
        )
    return enforce_foreign_keys(create_engine(url, **kwargs))


@lru_cache
def get_engine() -> Engine:
    return make_engine(get_settings().database_url)


@lru_cache
def get_identity_engine() -> Engine:
    return make_engine(get_settings().identity_database_url, remote=True)


def _session_scope(maker: sessionmaker[Session]) -> Iterator[Session]:
    """One transaction per request: committed on success, rolled back on error."""
    db = maker()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


@lru_cache
def get_identity_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_identity_engine(), expire_on_commit=False)


def get_db() -> Iterator[Session]:
    yield from _session_scope(get_sessionmaker())


def get_identity_db() -> Iterator[Session]:
    yield from _session_scope(get_identity_sessionmaker())
