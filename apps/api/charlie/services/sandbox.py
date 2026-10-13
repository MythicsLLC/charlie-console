"""Run rule SQL against staged rows, safely (plan §5.3).

On PostgreSQL each run gets a fresh schema, `run_<epoch>_<hex>`, created by
the application's own connection and loaded with the run's rows. The rules
then execute over a *separate* connection that logs in as SANDBOX_ROLE,
which can only SELECT from that schema; every query runs in a read-only
transaction under a statement timeout, and at most `row_cap` findings come
back. The schema is dropped when the run ends; maintenance sweeps any a crash
left behind. The SQL has already passed sql_check, and this layer does not
rely on that.

Local development and the tests run on SQLite: the same tables are built in a
private in-memory database, the SQL is translated from PostgreSQL by sqlglot,
and the connection is query-only with a deadline. It is a stand-in for
convenience, not a security boundary; production always takes the PostgreSQL
path.
"""

import json
import re
import secrets
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Any

import psycopg
import sqlglot
from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    Engine,
    Integer,
    LargeBinary,
    MetaData,
    Numeric,
    Table,
    Text,
    Time,
    text,
)
from sqlalchemy.types import TypeEngine

from charlie.models.core import Json
from charlie.services import rule_schema

SANDBOX_ROLE = "charlie_sandbox"
RUN_SCHEMA = re.compile(r"^run_(\d+)_[0-9a-f]{8}$")
# A schema a run may be pointed at besides its own: a workspace's.
SCHEMA_NAME = re.compile(r"^ws_\d+$")
TOTAL = "__charlie_total"
MAX_CELL = 200  # characters kept per finding cell


@dataclass
class Staged:
    """One table for a run: its schema, and its rows keyed by column name."""

    table: rule_schema.Table
    rows: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class Outcome:
    ok: bool
    total: int = 0
    columns: list[str] = field(default_factory=list)
    sample: list[list[str]] = field(default_factory=list)
    error: str = ""


@dataclass(frozen=True)
class Limits:
    password: str
    timeout_ms: int
    row_cap: int


def _sa_type(sql_type: str) -> TypeEngine[Any]:
    if sql_type.startswith("numeric"):
        return Numeric()
    types: dict[str, TypeEngine[Any]] = {
        "integer": Integer(),
        # The staging table's `unreadable` map: the type it really has, so a
        # rule that reads it behaves the same in the library's Test as in a
        # run. SQLite has no jsonb and takes the text variant.
        "jsonb": Json,
        "date": Date(),
        "boolean": Boolean(),
        "timestamptz": DateTime(timezone=True),
        "time": Time(),
        "bytea": LargeBinary(),
    }
    return types.get(sql_type, Text())


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return format(value.normalize(), "f") if value == value.to_integral() else str(value)
    shown = str(value)
    return shown if len(shown) <= MAX_CELL else shown[: MAX_CELL - 1] + "…"


def _wrap(sql: str, cap: int) -> str:
    """The rule as a subquery: total count alongside, and capped.

    The newlines matter: a rule may end in a `--` comment."""
    body = sql.strip().rstrip(";")
    return (
        f"SELECT finding.*, count(*) OVER () AS {TOTAL}\nFROM (\n{body}\n) AS finding\nLIMIT {cap}"
    )


def _outcome(names: list[str], rows: list[tuple[Any, ...]]) -> Outcome:
    total = int(rows[0][-1]) if rows else 0
    return Outcome(
        ok=True,
        total=total,
        columns=names[:-1],
        sample=[[_cell(v) for v in row[:-1]] for row in rows],
    )


def run(
    engine: Engine,
    staged: list[Staged],
    queries: dict[str, str],
    limits: Limits,
    in_place: str = "",
) -> dict[str, Outcome]:
    """Each query's outcome, by key. A failing query never stops the others.

    `in_place` is a schema the rules may also read, where the rows already
    live: a workspace's own (`charlie.services.staging`). It goes on the
    search path after the run's schema, so the run's reference tables are
    found first and a copy of up to 200 000 customer rows is not made at all.
    Only PostgreSQL has schemas; the SQLite stand-in takes its rows in
    `staged`, as it always has.
    """
    if not queries:
        return {}
    if engine.dialect.name == "postgresql":
        return _run_postgres(engine, staged, queries, limits, in_place)
    return _run_sqlite(staged, queries, limits)


# ------------------------------------------------------------------ PostgreSQL
def ensure_role(engine: Engine, password: str) -> None:
    """Create or update the sandbox role. Idempotent; run by charlie.migrate."""
    if engine.dialect.name != "postgresql":
        return
    if not password.replace("-", "").isalnum():
        raise ValueError("SANDBOX_PASSWORD may use only letters, digits and dashes")
    with engine.begin() as conn:
        exists = conn.scalar(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": SANDBOX_ROLE})
        verb = "ALTER" if exists else "CREATE"
        conn.execute(
            text(
                f"{verb} ROLE {SANDBOX_ROLE} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB "
                f"NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20 "
                f"PASSWORD '{password}'"
            )
        )
        # Defaults for every session it opens, on top of what each run sets.
        conn.execute(text(f"ALTER ROLE {SANDBOX_ROLE} SET default_transaction_read_only = on"))
        conn.execute(text(f"ALTER ROLE {SANDBOX_ROLE} SET statement_timeout = '30s'"))
        conn.execute(
            text(f"ALTER ROLE {SANDBOX_ROLE} SET idle_in_transaction_session_timeout = '60s'")
        )
        conn.execute(text(f"ALTER ROLE {SANDBOX_ROLE} SET temp_file_limit = '256MB'"))
        # It is granted nothing else: the application's tables in `public`
        # carry no grants to PUBLIC, so it can't read them.


def _conninfo(engine: Engine, password: str) -> str:
    url = engine.url.set(drivername="postgresql", username=SANDBOX_ROLE, password=password)
    return url.render_as_string(hide_password=False)


@contextmanager
def _run_schema(engine: Engine, staged: list[Staged]) -> Iterator[str]:
    schema = f"run_{int(time.time())}_{secrets.token_hex(4)}"
    try:
        with engine.begin() as conn:
            conn.execute(text(f'CREATE SCHEMA "{schema}"'))
            metadata = MetaData(schema=schema)
            for item in staged:
                table = Table(
                    item.table.name,
                    metadata,
                    *[Column(c.name, _sa_type(c.type)) for c in item.table.columns],
                )
                table.create(conn)
                if item.rows:
                    conn.execute(table.insert(), item.rows)
            conn.execute(text(f'GRANT USAGE ON SCHEMA "{schema}" TO {SANDBOX_ROLE}'))
            conn.execute(text(f'GRANT SELECT ON ALL TABLES IN SCHEMA "{schema}" TO {SANDBOX_ROLE}'))
        yield schema
    finally:
        with engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))


def _search_path(schema: str, in_place: str) -> str:
    names = [schema, *([in_place] if in_place else [])]
    return ", ".join(f'"{name}"' for name in names)


def _run_postgres(
    engine: Engine,
    staged: list[Staged],
    queries: dict[str, str],
    limits: Limits,
    in_place: str = "",
) -> dict[str, Outcome]:
    out: dict[str, Outcome] = {}
    if in_place and not SCHEMA_NAME.match(in_place):
        raise ValueError(f"Not a schema this may read: {in_place}")
    with (
        _run_schema(engine, staged) as schema,
        psycopg.connect(_conninfo(engine, limits.password), connect_timeout=10) as conn,
    ):
        for key, sql in queries.items():
            try:
                with conn.transaction(), conn.cursor() as cur:
                    cur.execute("SET TRANSACTION READ ONLY")
                    cur.execute(f"SET LOCAL statement_timeout = {int(limits.timeout_ms)}")
                    cur.execute(f"SET LOCAL search_path = {_search_path(schema, in_place)}")
                    # No parameters: psycopg leaves any % in the rule alone.
                    cur.execute(_wrap(sql, limits.row_cap).encode())
                    names = [d.name for d in cur.description or []]
                    out[key] = _outcome(names, cur.fetchall())
            except psycopg.errors.QueryCanceled:
                out[key] = Outcome(False, error=f"Stopped after {limits.timeout_ms / 1000:g}s.")
            except psycopg.Error as err:
                out[key] = Outcome(False, error=_pg_message(err, schema, in_place))
    return out


def _pg_message(err: psycopg.Error, schema: str, in_place: str = "") -> str:
    diag = err.diag
    message = diag.message_primary or str(err).splitlines()[0]
    # Neither schema name means anything to an analyst: a rule names
    # `stg_person_name`, and that is what an error about it should name.
    for name in (schema, in_place):
        if name:
            message = message.replace(f'"{name}".', "").replace(f"{name}.", "")
    return message


def drop_stale_schemas(engine: Engine, older_than_seconds: int = 3600) -> int:
    """Drop run schemas a crashed run left behind. Returns how many."""
    if engine.dialect.name != "postgresql":
        return 0
    cutoff = time.time() - older_than_seconds
    with engine.begin() as conn:
        names = conn.scalars(text("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'run\\_%'"))
        stale = [n for n in names if (m := RUN_SCHEMA.match(n)) and int(m.group(1)) < cutoff]
        for name in stale:
            conn.execute(text(f'DROP SCHEMA IF EXISTS "{name}" CASCADE'))
    return len(stale)


# ---------------------------------------------------------------------- SQLite
def _regexp(flags: int) -> Callable[[Any, Any], bool]:
    def match(pattern: Any, value: Any) -> bool:
        return value is not None and re.search(str(pattern), str(value), flags) is not None

    return match


def _deadline(timeout_ms: int) -> Callable[[], int]:
    """A progress handler that interrupts the query once time is up."""
    ends = time.monotonic() + timeout_ms / 1000

    def check() -> int:
        return int(time.monotonic() > ends)

    return check


def _sqlite_value(value: Any) -> Any:
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dict | list):
        return json.dumps(value)  # the `unreadable` map; SQLite binds no dict
    return value


def _run_sqlite(
    staged: list[Staged], queries: dict[str, str], limits: Limits
) -> dict[str, Outcome]:
    conn = sqlite3.connect(":memory:")
    try:
        conn.create_function("regexp", 2, _regexp(0), deterministic=True)
        conn.create_function("regexp_like", 2, lambda v, p: _regexp(0)(p, v), deterministic=True)
        conn.create_function(
            "regexp_i_like", 2, lambda v, p: _regexp(re.IGNORECASE)(p, v), deterministic=True
        )
        for item in staged:
            names = [c.name for c in item.table.columns]
            columns = ", ".join(f'"{n}"' for n in names)
            conn.execute(f'CREATE TABLE "{item.table.name}" ({columns})')
            marks = ", ".join("?" for _ in names)
            conn.executemany(
                f'INSERT INTO "{item.table.name}" VALUES ({marks})',  # noqa: S608 (our names)
                [tuple(_sqlite_value(row.get(n)) for n in names) for row in item.rows],
            )
        conn.commit()
        conn.execute("PRAGMA query_only = ON")
        out: dict[str, Outcome] = {}
        for key, sql in queries.items():
            conn.set_progress_handler(_deadline(limits.timeout_ms), 10_000)
            try:
                translated = sqlglot.transpile(sql, read="postgres", write="sqlite")[0]
                cursor = conn.execute(_wrap(translated, limits.row_cap))
                names = [d[0] for d in cursor.description or []]
                out[key] = _outcome(names, cursor.fetchall())
            except (sqlite3.Error, sqlglot.errors.SqlglotError) as err:
                message = str(err)
                if "interrupted" in message:
                    message = f"Stopped after {limits.timeout_ms / 1000:g}s."
                out[key] = Outcome(False, error=message)
        return out
    finally:
        conn.close()
