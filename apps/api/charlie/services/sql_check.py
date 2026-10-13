"""Static checks on rule SQL, before it is stored or tested.

A rule must be exactly one read-only SELECT. Execution in a sandboxed staging
schema, with a SELECT-only role, a statement timeout and a row cap, comes in
Phase 3 (plan §5.3); this is the first gate, and it stays in front of that.
"""

from dataclasses import dataclass, field

import sqlglot
from sqlglot import exp
from sqlglot.errors import ParseError

# Anything that writes, changes schema or reaches outside the query.
FORBIDDEN = (
    exp.Insert,
    exp.Update,
    exp.Delete,
    exp.Merge,
    exp.Create,
    exp.Drop,
    exp.Alter,
    exp.TruncateTable,
    exp.Command,
    exp.Into,
    exp.Grant,
    exp.Lock,  # SELECT ... FOR UPDATE
)

# Functions that change settings, sleep, signal other sessions, or read and
# write outside the query's own tables. Matched by name, and by prefix for
# the families (lo_*, pg_read_*, dblink*, ...).
#
# The *_to_xml* family takes a query or a schema as *text*, so a check made on
# the table names in the parse tree never sees what it reads. That is why this
# list is not what keeps one workspace out of another's rows: the sandbox role
# is granted nothing on a workspace's schema at all, and a run reads through a
# view owned by the application (`charlie.services.sandbox`). This list is the
# gate in front of that, not instead of it.
FORBIDDEN_FUNCTIONS = frozenset(
    {
        "set_config",
        "pg_sleep",
        "pg_sleep_for",
        "pg_sleep_until",
        "pg_terminate_backend",
        "pg_cancel_backend",
        "pg_reload_conf",
        "pg_rotate_logfile",
        "pg_notify",
        "pg_stat_file",
        "pg_ls_dir",
        "nextval",
        "setval",
        "query_to_xml",
        "query_to_xml_and_xmlschema",
        "query_to_xmlschema",
        "cursor_to_xml",
        "table_to_xml",
        "table_to_xml_and_xmlschema",
        "database_to_xml",
        "database_to_xmlschema",
        "database_to_xml_and_xmlschema",
        "schema_to_xml",
        "schema_to_xmlschema",
        "schema_to_xml_and_xmlschema",
        "table_to_xmlschema",
        "cursor_to_xmlschema",
    }
)
FORBIDDEN_PREFIXES = ("lo_", "pg_read_", "pg_ls_", "pg_advisory", "pg_try_advisory", "dblink")

MAX_SQL_LENGTH = 20_000


@dataclass
class Verdict:
    ok: bool
    errors: list[str] = field(default_factory=list)
    tables: list[str] = field(default_factory=list)


def check(sql: str) -> Verdict:
    text = (sql or "").strip()
    if not text:
        return Verdict(False, ["The SQL is empty."])
    if len(text) > MAX_SQL_LENGTH:
        return Verdict(False, [f"The SQL is longer than {MAX_SQL_LENGTH} characters."])
    try:
        statements = [s for s in sqlglot.parse(text, read="postgres") if s is not None]
    except ParseError as err:
        first = err.errors[0] if err.errors else {}
        where = f" (line {first.get('line')}, column {first.get('col')})" if first else ""
        return Verdict(False, [f"It does not parse as PostgreSQL{where}."])
    if len(statements) != 1:
        return Verdict(False, ["Write exactly one statement."])
    tree = statements[0]
    if not isinstance(tree, exp.Query):
        return Verdict(False, ["A rule must be a SELECT."])
    for node in tree.walk():
        if isinstance(node, FORBIDDEN):
            return Verdict(False, [f"{type(node).__name__.upper()} is not allowed in a rule."])
        if isinstance(node, exp.Anonymous):
            name = str(node.name).lower()
            if name in FORBIDDEN_FUNCTIONS or name.startswith(FORBIDDEN_PREFIXES):
                return Verdict(False, [f"{name}() is not allowed in a rule."])
    tables = sorted({t.name for t in tree.find_all(exp.Table) if t.name})
    return Verdict(True, tables=tables)
