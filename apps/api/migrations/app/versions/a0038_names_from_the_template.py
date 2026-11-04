"""A component's table is the component, and a column is the attribute

A workspace's staged rows were in `ws_7.stg_person_name`, whose columns were
the attributes snaked down to lower case: `person_number`,
`effective_start_date`. Nothing read like the HDL template it came from, so a
rule's author translated every name by hand - twice, once into the SQL and
once into the reason beside it - and a finding named a column no analyst could
search the template for.

The table is named after the component now, and each column after its
attribute, exactly as HDL spells them:

    ws_7."PersonName"       was ws_7.stg_person_name
      "PersonNumber"        was person_number
      "EffectiveStartDate"  was effective_start_date

The bookkeeping columns (`line_number`, `load_id`, `unreadable`) and the
fifteen flexfield slots keep their names: they are the console's own, not the
template's.

What this migration moves:

    ws_<id>.<table>         renamed, and every column named after an
                            attribute with it
    workspace_components    table_name, and staged_columns - the names the
                            last transform wrote, which the .dat is built by
    workspace_attributes    column_name
    rules                   sql and reason, so a rule already written and
                            approved goes on reading the rows it was written
                            about. Every rewrite is logged, old and new.

Renaming goes through a temporary name, because one attribute's new name can
be another's old one and the unique index over
`workspace_attributes.column_name` is checked per statement.

**Not backwards-compatible** (plan §9 asks for one release of it, and a rename
cannot give it): the previous image looks for `stg_person_name` and the column
names it stored, and both are gone once this has run. It goes out with the
build that reads the new names; `downgrade` puts every name back.

Revision ID: a0038
Revises: a0037
Create Date: 2026-11-04 10:00:00.000000

"""

import json
import logging
import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0038"
down_revision: str | None = "a0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

log = logging.getLogger("alembic.runtime.migration")

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# Its own copy of the naming, the way a0014, a0017 and a0023 carry theirs, so
# this migration keeps doing what it did when the services move on.
LIMIT = 63
FLEX = 15
BOOKKEEPING = ("line_number", "load_id", "unreadable")
KEPT = frozenset(BOOKKEEPING + tuple(f"flex{n}" for n in range(1, FLEX + 1)))
PORTABLE = "staging"
TEMPORARY = "__a0038_"
# Words that can stand where a table's alias would, and are not one.
NOT_AN_ALIAS = frozenset(
    "WHERE LEFT RIGHT INNER OUTER FULL CROSS NATURAL JOIN GROUP ORDER LIMIT "
    "UNION HAVING ON AS SELECT".split()
)


def snake(label: str) -> str:
    """What a name used to become: `PersonName` -> `person_name`."""
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def identifier(name: str, taken: set[str]) -> str:
    """What it becomes: its own name, as HDL spells it."""
    base = re.sub(r"[^A-Za-z0-9_]+", "_", (name or "").strip()).strip("_") or "column"
    if base[0].isdigit():
        base = f"_{base}"
    spoken_for = {held.lower() for held in taken}
    for attempt in range(1, 1000):
        suffix = "" if attempt == 1 else f"_{attempt}"
        candidate = base[: LIMIT - len(suffix)] + suffix
        if candidate.lower() not in spoken_for:
            return candidate
    raise RuntimeError(f"No free name for {name!r}")


def sql_name(name: str) -> str:
    """The name as a rule has to write it."""
    return name if re.match(r"^[a-z_][a-z0-9_]*$", name) else f'"{name}"'


def _names(old: str, new: str, forward: bool) -> tuple[str, str]:
    """The name to look for and the name to put in its place."""
    return (old, new) if forward else (new, old)


# ------------------------------------------------- a workspace's own tables
def _quoted(workspace_id: int, table: str, postgres: bool) -> str:
    """The table as a statement names it. SQLite has no schemas, so the schema
    is folded into the name (`charlie.services.staging`)."""
    return f'"ws_{workspace_id}"."{table}"' if postgres else f'"ws_{workspace_id}__{table}"'


def _bare(workspace_id: int, table: str, postgres: bool) -> tuple[str, str | None]:
    """The table and schema as the inspector asks for them."""
    if postgres:
        return table, f"ws_{workspace_id}"
    return f"ws_{workspace_id}__{table}", None


def _columns_of(conn: sa.Connection, workspace_id: int, table: str, postgres: bool) -> set[str]:
    """The table's columns, or nothing at all when there is no table: a
    component can carry a name without ever having been transformed."""
    name, schema = _bare(workspace_id, table, postgres)
    inspector = sa.inspect(conn)
    if not inspector.has_table(name, schema=schema):
        return set()
    return {c["name"] for c in inspector.get_columns(name, schema=schema)}


def _rename_column(
    conn: sa.Connection, workspace_id: int, table: str, old: str, new: str, postgres: bool
) -> None:
    conn.execute(
        sa.text(
            f'ALTER TABLE {_quoted(workspace_id, table, postgres)} RENAME COLUMN "{old}" TO "{new}"'
        )
    )


def _rename_table(
    conn: sa.Connection, workspace_id: int, old: str, new: str, postgres: bool
) -> None:
    if old == new or not _columns_of(conn, workspace_id, old, postgres):
        return
    target = new if postgres else f"ws_{workspace_id}__{new}"
    conn.execute(
        sa.text(f'ALTER TABLE {_quoted(workspace_id, old, postgres)} RENAME TO "{target}"')
    )


def _store(conn: sa.Connection, workspace_id: int, component_id: int, table: str, staged: list[str]) -> None:
    statement = sa.text(
        "UPDATE workspace_components SET table_name = :t, staged_columns = :s "
        "WHERE workspace_id = :w AND component_id = :c"
    ).bindparams(sa.bindparam("s", type_=Json))
    conn.execute(statement, {"t": table, "s": staged, "w": workspace_id, "c": component_id})


def _move(conn: sa.Connection, forward: bool) -> None:
    """Every workspace's tables and columns, and the names recorded for them.

    Both directions are computed from the names the workspace itself holds
    (`workspace_attributes.name`, the catalog's component), so neither relies
    on a derived name having been stored correctly.
    """
    postgres = conn.dialect.name == "postgresql"
    links = conn.execute(
        sa.text(
            "SELECT wc.workspace_id, wc.component_id, wc.table_name, wc.staged_columns, cc.name "
            "FROM workspace_components wc JOIN catalog_components cc ON cc.id = wc.component_id "
            "ORDER BY wc.workspace_id, wc.component_id"
        )
    ).all()

    taken: dict[int, set[str]] = {}
    for workspace_id, component_id, table_name, staged, component in links:
        if not table_name:
            continue  # never transformed: no table, and no name to move
        spoken_for = taken.setdefault(workspace_id, set())
        wanted = identifier(component, set()) if forward else f"stg_{snake(component)}"
        new_name = identifier(wanted, spoken_for)
        spoken_for.add(new_name)

        rows = conn.execute(
            sa.text(
                "SELECT id, name, column_name FROM workspace_attributes "
                "WHERE workspace_id = :w AND component_id = :c ORDER BY position, id"
            ),
            {"w": workspace_id, "c": component_id},
        ).all()
        held = _columns_of(conn, workspace_id, table_name, postgres)
        # id, the column it is in, a name nothing else can hold, the new one.
        moves: list[tuple[int, str, str, str]] = []
        columns: set[str] = set(KEPT)
        for index, (row_id, name, column) in enumerate(rows):
            if column in KEPT:
                continue  # a flexfield slot or a bookkeeping column: not ours to rename
            wanted = identifier(name, set()) if forward else snake(name)
            fresh = identifier(wanted, columns)
            columns.add(fresh)
            if fresh != column:
                moves.append((row_id, column, f"{TEMPORARY}{index}", fresh))

        # Through the temporary name, because one attribute's new column can
        # be another's current one.
        for _row_id, column, temporary, _fresh in moves:
            if column in held:
                _rename_column(conn, workspace_id, table_name, column, temporary, postgres)
        for _row_id, column, temporary, fresh in moves:
            if column in held:
                _rename_column(conn, workspace_id, table_name, temporary, fresh, postgres)
        for row_id, _column, temporary, _fresh in moves:
            conn.execute(
                sa.text("UPDATE workspace_attributes SET column_name = :n WHERE id = :i"),
                {"n": temporary, "i": row_id},
            )
        for row_id, _column, _temporary, fresh in moves:
            conn.execute(
                sa.text("UPDATE workspace_attributes SET column_name = :n WHERE id = :i"),
                {"n": fresh, "i": row_id},
            )

        _rename_table(conn, workspace_id, table_name, new_name, postgres)
        renamed = {column: fresh for _row_id, column, _temporary, fresh in moves}
        written = json.loads(staged) if isinstance(staged, str) else list(staged or [])
        _store(
            conn,
            workspace_id,
            component_id,
            new_name,
            [renamed.get(name, name) for name in written],
        )
        if renamed or new_name != table_name:
            log.info(
                "a0038: ws_%s.%s -> %s, %d column(s) renamed",
                workspace_id,
                table_name,
                new_name,
                len(renamed),
            )


# ------------------------------------------------------------ stored rules
def _swap(text: str, before: str, after: str) -> str:
    """Every spelling of `before` - quoted or bare - becomes `after`.

    A bare name preceded by a dot is left alone: that is a qualified column,
    and the only qualifier whose columns moved is the staging table's own
    alias, which `_rename_sql` handles by name.
    """
    pattern = rf'"{re.escape(before)}"|(?<![\w."]){re.escape(before)}\b'
    return re.sub(pattern, after.replace("\\", r"\\"), text)


def _aliases(sql: str, tables: set[str]) -> set[str]:
    """What the SQL calls the table holding the rows being validated."""
    found: set[str] = set()
    for match in re.finditer(
        r'FROM\s+("[^"]+"|[A-Za-z_]\w*)(?:\s+AS)?\s+([A-Za-z_]\w*)', sql, re.IGNORECASE
    ):
        table, alias = match.group(1).strip('"'), match.group(2)
        if table in tables and alias.upper() not in NOT_AN_ALIAS:
            found.add(alias)
    return found


def _rename_sql(sql: str, tables: dict[str, str], own: set[str], forward: bool) -> str:
    if not (sql or "").strip():
        return sql
    for old, new in tables.items():
        before, after = _names(old, new, forward)
        sql = _swap(sql, before, sql_name(after))
    spellings = set(tables) | set(tables.values()) | {PORTABLE}
    aliases = _aliases(sql, spellings)
    for attribute in sorted(own, key=len, reverse=True):
        before, after = _names(snake(attribute), identifier(attribute, set()), forward)
        if not before or before == after:
            continue
        written = sql_name(after)
        for alias in aliases:
            sql = re.sub(rf"\b{alias}\.{re.escape(before)}\b", f"{alias}.{written}", sql)
        sql = _swap(sql, before, written)
    return sql


def _rename_reason(reason: str, tables: dict[str, str], own: set[str], forward: bool) -> str:
    """A reason's `{token}`s. Never quoted: a reason is a sentence, and its
    names are matched by name (`charlie.services.reasons`)."""
    if "{" not in (reason or ""):
        return reason
    names: dict[str, str] = {}
    for old, new in tables.items():
        before, after = _names(old, new, forward)
        names[before] = after
    for attribute in sorted(own):
        before, after = _names(snake(attribute), identifier(attribute, set()), forward)
        if before and before != after:
            names[before] = after

    def one(match: re.Match[str]) -> str:
        parts = [part.strip() for part in match.group(1).split(".")]
        if not any(part in names for part in parts):
            return match.group(0)  # a name this component has not got, left as written
        return "{" + ".".join(names.get(part, part) for part in parts) + "}"

    return re.sub(r"\{([^{}]*)\}", one, reason)


def _rules(conn: sa.Connection, forward: bool) -> None:
    """Every stored rule's SQL and reason, renamed the way the tables were.

    A component rule names its component's table and columns; a wider one
    names `staging` and the columns the components in its reach share, so for
    those the catalog's whole vocabulary is mapped. A column qualified by
    anything but the staging table's own alias is left alone: that is a
    reference table, whose columns are the pod's and have not moved.
    """
    components = {
        str(name) for (name,) in conn.execute(sa.text("SELECT name FROM catalog_components")).all()
    }
    attributes: dict[int, set[str]] = {}
    for component_id, name in conn.execute(
        sa.text("SELECT component_id, name FROM component_attributes")
    ).all():
        attributes.setdefault(int(component_id), set()).add(str(name))
    everything = {name for names in attributes.values() for name in names}
    tables = {f"stg_{snake(name)}": identifier(name, set()) for name in components}

    for rule_id, component_id, sql, reason in conn.execute(
        sa.text("SELECT id, component_id, sql, reason FROM rules ORDER BY id")
    ).all():
        own = attributes.get(int(component_id), everything) if component_id else everything
        fresh_sql = _rename_sql(sql or "", tables, own, forward)
        fresh_reason = _rename_reason(reason or "", tables, own, forward)
        if fresh_sql == (sql or "") and fresh_reason == (reason or ""):
            continue
        conn.execute(
            sa.text("UPDATE rules SET sql = :s, reason = :r WHERE id = :i"),
            {"s": fresh_sql, "r": fresh_reason, "i": rule_id},
        )
        log.info("a0038: rule %s rewritten\n  was: %s\n  now: %s", rule_id, sql, fresh_sql)


def upgrade() -> None:
    conn = op.get_bind()
    _move(conn, forward=True)
    _rules(conn, forward=True)


def downgrade() -> None:
    conn = op.get_bind()
    _rules(conn, forward=False)
    _move(conn, forward=False)
