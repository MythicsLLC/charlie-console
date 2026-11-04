"""The table a workspace's transformed rows live in, and every statement that
touches it.

One table per component per workspace, in a schema of the workspace's own:
`ws_7."PersonName"`. The table is named after the component and its columns
after the attributes, as HDL spells them, so the word an analyst reads in the
template is the word in the SQL - which is also why nearly every name here is
quoted (`rule_schema.sql_name`): PostgreSQL would fold an unquoted
`PersonName` to `personname`. Its columns are the component's attributes as
*this*
workspace loads them (`charlie.services.registry`), which is why the table is
per workspace and not per component: the golden template is the default shape,
and a pod's descriptive flexfields widen it for one customer and not another,
so the set of columns cannot be declared in a migration.

Created lazily, the first time a component is transformed. Widened by
`ALTER TABLE ADD COLUMN` and never otherwise: a column is never dropped,
renamed or retyped, so rows staged by an earlier build still read correctly.

Written whole or not at all. The transform replaces the component's rows in
one transaction and stamps what it wrote on `WorkspaceComponent`, so a run can
tell a complete set from a partial one instead of reporting a short record
count as though it were the whole of it.

Two statements take rows out: `clear`, which only `charlie.services.wipe`
calls, and the delete inside `write`, which replaces them with the next
transform's. Everything else that stops trusting the rows calls `unstamp`
instead and leaves them where they are.

A rule run never reads this table directly and the sandbox role is granted
nothing on these schemas. The run creates a view over the table in its own
schema instead, owned by the application, which is what lets a rule read the
rows without a grant that another rule could abuse - see
`charlie.services.sandbox`.

Alembic does not own these schemas. `routers/workspaces` drops a workspace's
schema with it, and `charlie.maintenance` sweeps any that outlive their
workspace, so a crashed delete cannot leave customer rows behind.

SQLite has no schemas, and `services/sandbox` already states it is a stand-in
for convenience there rather than a security boundary. The tests therefore
hold these tables in `main` under the name the schema would have qualified -
`ws_7__PersonName` - and the sandbox keeps copying rows into its own
in-memory database. Only the PostgreSQL path reads in place.
"""

import logging
import re
from collections.abc import Callable, Collection, Sequence
from typing import Any

from sqlalchemy import (
    Column,
    Engine,
    Integer,
    MetaData,
    String,
    Table,
    delete,
    func,
    insert,
    inspect,
    select,
    text,
)
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent, Workspace, WorkspaceAttribute, WorkspaceComponent
from charlie.models.base import utcnow
from charlie.models.core import Json
from charlie.models.customer_data import BUILDERS, MAPPED, customer_data_rows
from charlie.services import banks, customer_data, registry, rule_schema, transform

log = logging.getLogger("charlie.staging")

# Mixed case, because an HDL name is mixed case. Every statement here quotes
# the names it puts in, so case is carried through rather than folded.
IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")
SCHEMA = re.compile(r"^ws_(\d+)$")
# An attribute that will not convert keeps its text here, by column, so
# validation still sees what the customer wrote: a date column cannot hold
# "not a date", and a NULL reads back as a clean empty cell.
UNREADABLE = "unreadable"
CHUNK = 5_000  # rows per executemany
# Line 1 of the .dat is METADATA, so the first record is line 2 and a finding
# names the line HDL will report.
FIRST_RECORD_LINE = 2
SAMPLE = 50  # unreadable cells kept for the check to show


class BadIdentifier(Exception):
    """A name that is not safe to put in a statement. Unreachable through the
    registry, which is where every name these statements use comes from."""


def quote(name: str) -> str:
    """The only place a name becomes an identifier in a statement."""
    return f'"{_checked(name)}"'


def schema_of(workspace_id: int) -> str:
    return f"ws_{int(workspace_id)}"


def _postgres(db: Session | Engine) -> bool:
    bind = db.get_bind() if isinstance(db, Session) else db
    return bind.dialect.name == "postgresql"


def _physical(workspace_id: int, table_name: str, postgres: bool) -> tuple[str | None, str]:
    """The schema and table a statement names. On SQLite the schema is folded
    into the table's own name, because there are no schemas to qualify with."""
    schema = _checked(schema_of(workspace_id))
    table_name = _checked(table_name)
    return (schema, table_name) if postgres else (None, f"{schema}__{table_name}")


def _checked(name: str) -> str:
    """The name itself, once it is safe to put in a statement."""
    if not IDENTIFIER.match(name):
        raise BadIdentifier(name)
    return name


def table_of(
    workspace_id: int, table_name: str, rows: Sequence[WorkspaceAttribute], *, postgres: bool
) -> Table:
    """The staging table as SQLAlchemy, built from the registry's rows.

    A fresh `MetaData` every call: the shape changes as attributes are added,
    and a cached one would answer with the shape of an earlier build.
    """
    schema, physical = _physical(workspace_id, table_name, postgres)
    columns: list[Column[Any]] = [
        Column("line_number", Integer, primary_key=True, autoincrement=False),
        Column("load_id", String(40), nullable=False, default=""),
        Column(UNREADABLE, Json, nullable=False, default=dict),
        # The flexfield slots, in every table whether or not this workspace
        # fills any of them: they are what an attribute the catalog cannot
        # name is written into (`charlie.services.registry`).
        *(Column(name, String(240)) for name in rule_schema.FLEX_NAMES),
    ]
    reserved = {c.name for c in columns}
    for row in rows:
        if row.column_name in reserved:
            continue  # a flexfield: its slot is already declared above
        bank = banks.BANKS[banks.key_for(row.data_type)]
        columns.append(Column(_checked(row.column_name), BUILDERS[bank.sql_type]()))
    return Table(physical, MetaData(schema=schema), *columns)


def _link(db: Session, workspace_id: int, component_id: int) -> WorkspaceComponent:
    link = db.get(WorkspaceComponent, (workspace_id, component_id))
    if link is None:  # the caller has already required the component
        raise LookupError(f"{component_id} is not in workspace {workspace_id}")
    return link


def ensure_table(db: Session, workspace_id: int, component: CatalogComponent) -> Table:
    """The component's table, created or widened to hold what the registry
    says this workspace holds.

    Every live row, not only the attributes being written: the registry is
    the workspace's copy of the component (a0034), so an attribute nobody
    loads today still has a column, and turning it on is a decision rather
    than a migration. Everything that reads the table builds its shape from
    the same rows, so the two cannot disagree.

    Append-only. Columns the registry no longer lists stay where they are:
    an attribute that stops being loaded keeps its column and stops being
    written, and a retired one's values are still in the rows beneath it.
    """
    rows = registry.live(db, workspace_id, component.id)
    link = _link(db, workspace_id, component.id)
    postgres = _postgres(db)
    if not link.table_name:
        taken = set(
            db.scalars(
                select(WorkspaceComponent.table_name).where(
                    WorkspaceComponent.workspace_id == workspace_id
                )
            ).all()
        )
        link.table_name = registry_table_name(component.name, taken)
        db.flush()
    table = table_of(workspace_id, link.table_name, rows, postgres=postgres)
    conn = db.connection()
    if postgres:
        conn.execute(text(f"CREATE SCHEMA IF NOT EXISTS {quote(schema_of(workspace_id))}"))
    present = _columns_present(db, table)
    if present is None:
        # checkfirst: two transforms of one component at once both see no
        # table. The loser of that race finds it already there.
        table.create(conn, checkfirst=True)
    else:
        missing = [c for c in table.columns if c.name not in present]
        for column in missing:
            kind = column.type.compile(conn.dialect)
            conn.execute(
                text(f"ALTER TABLE {_sql_name(table)} ADD COLUMN {quote(column.name)} {kind}")
            )
        if missing:
            log.info("widened %s by %s", _sql_name(table), ", ".join(c.name for c in missing))
    return table


def registry_table_name(component_name: str, taken: set[str]) -> str:
    """`PersonName`, and a free variant where two components are named alike
    but for case. Sticky from here on: it is stored on the link row."""
    return rule_schema.identifier(component_name, taken)


def _sql_name(table: Table) -> str:
    schema = table.schema
    return f"{quote(schema)}.{quote(table.name)}" if schema else quote(table.name)


def _columns_present(db: Session, table: Table) -> set[str] | None:
    """The table's columns, or None when it does not exist yet."""
    inspector = inspect(db.connection())
    if not inspector.has_table(table.name, schema=table.schema):
        return None
    return {c["name"] for c in inspector.get_columns(table.name, schema=table.schema)}


def write(
    db: Session,
    workspace_id: int,
    component: CatalogComponent,
    rows: Sequence[WorkspaceAttribute],
    result: transform.Result,
    load_id: str,
) -> int:
    """Replace the component's staged rows with the transform's, whole.

    Nothing partial survives this call: the delete, the insert and the
    counters are one transaction, so a run reads either the set this wrote or
    the set before it. The counters are what a run checks (`completeness`)
    before it stages anything.
    """
    table = ensure_table(db, workspace_id, component)
    at = {header: index for index, header in enumerate(result.headers)}
    payload: list[dict[str, Any]] = []
    sample: list[list[str]] = []
    unreadable_total = 0
    for index, row in enumerate(result.rows):
        line = index + FIRST_RECORD_LINE
        record: dict[str, Any] = {"line_number": line, "load_id": load_id}
        unreadable: dict[str, str] = {}
        for entry in rows:
            position = at.get(entry.name)
            cell = row[position] if position is not None and position < len(row) else ""
            value, ok = customer_data.as_type(cell, entry.data_type)
            if not ok:
                unreadable[entry.column_name] = cell
                unreadable_total += 1
                if len(sample) < SAMPLE:
                    sample.append([str(line), entry.name, cell])
            record[entry.column_name] = value
        record[UNREADABLE] = unreadable
        payload.append(record)

    conn = db.connection()
    conn.execute(delete(table))
    for start in range(0, len(payload), CHUNK):
        conn.execute(insert(table), payload[start : start + CHUNK])
    link = _link(db, workspace_id, component.id)
    link.staged_rows = len(payload)
    link.staged_at = utcnow()
    link.staged_load_id = load_id
    link.staged_columns = [entry.column_name for entry in rows]
    link.staged_unreadable = unreadable_total
    link.staged_unreadable_sample = sample
    return len(payload)


def source_of(db: Session, workspace_id: int, component: CatalogComponent) -> str:
    """The staged table, quoted, for a run to read through a view over it.

    The sandbox role is granted nothing here and never needs to be: the view
    the run creates is owned by the application and checks privileges as its
    owner (`charlie.services.sandbox`). So no rule can reach another
    workspace's rows whatever the SQL gate made of it.
    """
    link = _link(db, workspace_id, component.id)
    if not link.table_name:
        return ""
    rows = registry.live(db, workspace_id, component.id)
    table = table_of(workspace_id, link.table_name, rows, postgres=_postgres(db))
    if _columns_present(db, table) is None:
        return ""
    return _sql_name(table)


def reclaim_slots(
    db: Session, workspace_id: int, component: CatalogComponent, wanted: Collection[str]
) -> list[str]:
    """Give back every flexfield slot nothing is using, and say which went.

    Two kinds of slot are nobody's. One retired, which until 0873a64 happened
    on every transform: the registry compared a pod segment's declared type
    against the VARCHAR a slot actually holds, so a DATE or NUMBER segment was
    retired and re-slotted each time, and two of them walked a component
    through fourteen slots in six transforms. One live but unwanted, which is
    every slot the pod took for an attribute no template carries: the pod has
    stopped widening a component at all (`charlie.services.registry`), so
    those rows have nothing left asking for them.

    Only a column with nothing whatever in it comes back. A slot still holding
    values is left where it is, however retired or unwanted the row is,
    because handing it to a new attribute would hand that attribute an old
    one's data. The column itself is not dropped: every slot exists in the
    table from the day it is created, so a reclaimed one is an empty column
    that has simply stopped being spoken for.
    """
    spare = [
        row
        for row in registry.all_rows(db, workspace_id, component.id)
        if row.column_name in rule_schema.FLEX_NAMES
        and (row.retired_at is not None or row.name not in wanted)
    ]
    if not spare:
        return []
    empty = _empty_columns(db, workspace_id, component, [row.column_name for row in spare])
    freed = [row for row in spare if row.column_name in empty]
    for row in freed:
        db.delete(row)
    if freed:
        db.flush()  # the slots are asked for again in the same request
        log.info(
            "reclaimed %d flexfield slot(s) on %s/%s: %s",
            len(freed),
            workspace_id,
            component.name,
            ", ".join(row.column_name for row in freed),
        )
    return [row.column_name for row in freed]


def _empty_columns(
    db: Session, workspace_id: int, component: CatalogComponent, names: list[str]
) -> set[str]:
    """Those of `names` the staging table holds nothing in. A table that does
    not exist yet holds nothing at all."""
    link = db.get(WorkspaceComponent, (workspace_id, component.id))
    if link is None or not link.table_name:
        return set(names)
    table = table_of(workspace_id, link.table_name, [], postgres=_postgres(db))
    present = _columns_present(db, table)
    if present is None:
        return set(names)
    asked = [name for name in names if name in present]
    if not asked:
        return set(names)
    # One statement, not one per column: `count(col)` passes over NULLs, so a
    # zero is a column with nothing in it.
    counts = db.execute(select(*[func.count(table.c[name]) for name in asked])).one()
    held = {name for name, count in zip(asked, counts, strict=True) if count}
    return set(names) - held


def unstamp(db: Session, workspace_id: int, component_id: int) -> None:
    """Forget that the staged rows stand for anything, and leave them there.

    Called when the transform stops standing for the data without the data
    itself being in question: the source keys that built these rows changed,
    so they have to be built again, but the customer has sent nothing new.
    Taking the rows out of the database is not this function's business -
    there are two events that do that and no others
    (`charlie.services.wipe`).

    Unstamped is as good as gone to every reader. `completeness` says the
    component has not been transformed, which is what a rule run checks; the
    .dat asks the same question through `ComponentProgress.validated_at`; and
    `staged_columns` is what `_text_rows` reads the row by, so with it
    emptied `read` and `rows_at` return nothing. The next transform replaces
    the rows whole (`write`), so nothing beneath this is ever read again.
    """
    link = db.get(WorkspaceComponent, (workspace_id, component_id))
    if link is None:
        return
    link.staged_rows, link.staged_at, link.staged_load_id = 0, None, ""
    link.staged_columns = []
    # These hold the customer's own cells - the values that would not convert
    # - and they describe a transform that no longer stands.
    link.staged_unreadable, link.staged_unreadable_sample = 0, []


def clear(db: Session, workspace_id: int, component_id: int) -> int:
    """Take the staged rows out of the database. Returns how many went.

    One of the two things a wipe does to a component (`clear_landing` is the
    other). Only `charlie.services.wipe` calls it, which is what keeps the
    number of events that destroy customer data at two.

    The table itself stays, and so does every column in it. Columns are never
    dropped - a workspace's flexfield columns least of all - so the next
    workbook lands into the shape this workspace already agreed on.
    """
    link = db.get(WorkspaceComponent, (workspace_id, component_id))
    if link is None:
        return 0
    held = 0
    if link.table_name:
        rows = registry.live(db, workspace_id, component_id)
        table = table_of(workspace_id, link.table_name, rows, postgres=_postgres(db))
        if _columns_present(db, table) is not None:
            held = db.connection().scalar(select(func.count()).select_from(table)) or 0
            db.connection().execute(delete(table))
    unstamp(db, workspace_id, component_id)
    return held


def drop_table(db: Session, workspace_id: int, component_id: int) -> int:
    """The component's staging table, and everything in it. Returns the rows.

    The one place a column of a workspace's own is dropped - and it drops the
    whole table rather than a column of it, because the only caller is a
    component leaving the workspace (`charlie.services.wipe.component_left`).
    The shape this workspace agreed on then describes nothing it loads, and
    the rows beneath it belong to no journey.

    Everything that keeps the component keeps its table: `clear` empties it
    and `unstamp` does not touch it. Called while the link row is still here,
    because that is what names the table.
    """
    link = db.get(WorkspaceComponent, (workspace_id, component_id))
    if link is None or not link.table_name:
        return 0
    rows = registry.live(db, workspace_id, component_id)
    table = table_of(workspace_id, link.table_name, rows, postgres=_postgres(db))
    if _columns_present(db, table) is None:
        return 0  # the component was never transformed: there is no table
    held = db.connection().scalar(select(func.count()).select_from(table)) or 0
    table.drop(db.connection())
    return held


def count(db: Session, workspace_id: int, component: CatalogComponent) -> int | None:
    """How many rows the table holds, or None when there is no table."""
    link = _link(db, workspace_id, component.id)
    if not link.table_name:
        return None
    table = table_of(workspace_id, link.table_name, [], postgres=_postgres(db))
    if _columns_present(db, table) is None:
        return None
    return db.connection().scalar(select(func.count()).select_from(table)) or 0


def completeness(db: Session, workspace_id: int, component: CatalogComponent) -> str:
    """Empty when the staged set is whole, else why a run must not use it."""
    link = _link(db, workspace_id, component.id)
    if link.staged_at is None or not link.table_name:
        return f"{component.name} has not been transformed yet. Run the transform first."
    held = count(db, workspace_id, component)
    if held != link.staged_rows:
        return (
            f"{component.name}'s rows are incomplete: the last transform staged "
            f"{link.staged_rows} and the table holds {held}. Run the transform again."
        )
    return ""


def read(
    db: Session, workspace_id: int, component: CatalogComponent, skip: Collection[int] = ()
) -> tuple[list[str], list[list[str]]]:
    """The staged rows as HDL text, in the shape `transform.rows_from_xlsx`
    returns, so the .dat builder and validation take them unchanged.

    `skip` holds line numbers to leave out: the records a rule rejected and
    keeps out of the .dat (`charlie.services.dat_files.excluded_lines`). The
    filtering is here rather than in SQL because the set can run to thousands
    of lines, which is no shape for an IN list.
    """
    left_out = set(skip)
    headers, rows = _text_rows(db, workspace_id, component, lambda line: line not in left_out)
    return headers, [row for _, row in rows]


def rows_at(
    db: Session, workspace_id: int, component: CatalogComponent, lines: Collection[int]
) -> tuple[list[str], list[tuple[int, list[str]]]]:
    """The staged rows at these line numbers, in file order, each with its
    line: the records a run flagged, for the workbook that goes back to the
    customer. A line that is not there any more is simply not returned.
    """
    wanted = set(lines)
    return _text_rows(db, workspace_id, component, lambda line: line in wanted)


def _text_rows(
    db: Session,
    workspace_id: int,
    component: CatalogComponent,
    keep: Callable[[int], bool],
) -> tuple[list[str], list[tuple[int, list[str]]]]:
    """Every staged row `keep` wants, as the text the customer's file held."""
    link = _link(db, workspace_id, component.id)
    # What the last write filled, in its order - not every live attribute: a
    # column an attribute no longer loaded left behind holds nothing, and the
    # .dat must not carry an empty field for it.
    by_column = {row.column_name: row for row in registry.live(db, workspace_id, component.id)}
    rows = [by_column[name] for name in link.staged_columns or [] if name in by_column]
    if not link.table_name or not rows:
        return [], []
    table = table_of(workspace_id, link.table_name, rows, postgres=_postgres(db))
    if _columns_present(db, table) is None:
        return [], []
    found = db.connection().execute(select(table).order_by(table.c.line_number)).mappings().all()
    headers = [row.name for row in rows]
    out: list[tuple[int, list[str]]] = []
    for record in found:
        line = int(record["line_number"])
        if not keep(line):
            continue
        unreadable = record[UNREADABLE] or {}
        out.append(
            (
                line,
                [
                    # The text that would not convert, where there was one:
                    # the column holds NULL for it, and NULL reads back as a
                    # clean empty cell, which is not what the file says.
                    unreadable.get(
                        row.column_name,
                        transform.format_value(record[row.column_name], row.data_type)[0],
                    )
                    for row in rows
                ],
            )
        )
    return headers, out


def sandbox_rows(
    db: Session, workspace_id: int, component: CatalogComponent, table: rule_schema.Table
) -> list[dict[str, Any]]:
    """The staged rows keyed by column name, for a sandbox that has to hold a
    copy of them: SQLite, in the tests and local development. PostgreSQL reads
    the table where it stands and never calls this.
    """
    link = _link(db, workspace_id, component.id)
    rows = registry.live(db, workspace_id, component.id)
    if not link.table_name or not rows:
        return []
    physical = table_of(workspace_id, link.table_name, rows, postgres=_postgres(db))
    if _columns_present(db, physical) is None:
        return []
    wanted = {c.name for c in table.columns}
    found = (
        db.connection().execute(select(physical).order_by(physical.c.line_number)).mappings().all()
    )
    return [{name: record[name] for name in wanted if name in record} for record in found]


def backfill(db: Session) -> int:
    """Fill the tables for the components a build before a0023 had staged.

    Their rows are in the mapped banks of `customer_data_rows`. Each slice is
    written to its own table and its mapped rows deleted in the same
    transaction, so nothing is read from two places and no analyst has to
    transform anything again. Idempotent: a slice with a table already has
    `staged_at` set and is passed over.
    """
    filled = 0
    links = db.scalars(
        select(WorkspaceComponent).where(WorkspaceComponent.staged_at.is_(None))
    ).all()
    for link in links:
        component = db.get(CatalogComponent, link.component_id)
        if component is None:
            continue
        headers, text_rows = customer_data.mapped_rows(db, link.workspace_id, link.component_id)
        if not text_rows:
            continue
        by_name = {row.name: row for row in registry.live(db, link.workspace_id, component.id)}
        entries = [by_name[header] for header in headers if header in by_name]
        if not entries:
            continue
        write(
            db,
            link.workspace_id,
            component,
            entries,
            transform.Result(headers=headers, rows=text_rows, notes=[]),
            f"backfill-{link.workspace_id}-{link.component_id}",
        )
        db.execute(
            delete(customer_data_rows).where(
                customer_data_rows.c.workspace_id == link.workspace_id,
                customer_data_rows.c.component_id == link.component_id,
                customer_data_rows.c.stage == MAPPED,
            )
        )
        filled += 1
    return filled


def drop_schema(db: Session, workspace_id: int) -> None:
    """Everything this workspace staged, with the workspace."""
    if _postgres(db):
        db.connection().execute(
            text(f"DROP SCHEMA IF EXISTS {quote(schema_of(workspace_id))} CASCADE")
        )
        return
    conn = db.connection()
    prefix = f"{schema_of(workspace_id)}__"
    names = conn.scalars(
        text("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE :like"),
        {"like": f"{prefix}%"},
    ).all()
    for name in names:
        conn.execute(text(f"DROP TABLE IF EXISTS {quote(name)}"))


def drop_orphan_schemas(engine: Engine) -> int:
    """Drop the schemas of workspaces that no longer exist. Returns how many.

    A delete that crashed between dropping the schema and committing the row,
    or the other way about, leaves one behind; customer rows must not outlive
    the workspace that held them.
    """
    if not _postgres(engine):
        return 0
    with engine.begin() as conn:
        live = set(conn.scalars(select(Workspace.id)).all())
        names = conn.scalars(
            text(r"SELECT nspname FROM pg_namespace WHERE nspname LIKE 'ws\_%'")
        ).all()
        orphans = [
            name
            for name in names
            if (match := SCHEMA.match(name)) and int(match.group(1)) not in live
        ]
        for name in orphans:
            conn.execute(text(f"DROP SCHEMA IF EXISTS {quote(name)} CASCADE"))
    return len(orphans)
