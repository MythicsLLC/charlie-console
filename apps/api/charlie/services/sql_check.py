"""Static checks on rule SQL, before it is stored or tested.

A rule must be exactly one read-only SELECT. Execution in a sandboxed staging
schema, with a SELECT-only role, a statement timeout and a row cap, comes in
Phase 3 (plan §5.3); this is the first gate, and it stays in front of that.
"""

import re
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

# The wildcard a rule may write where a table name goes. Its meaning, and why
# a rule has one at all, belong to `charlie.services.rule_schema`, which
# re-exports these and fills it in; the spelling lives here because this is
# the module both that one and the formatter below are built on, and one
# spelling is what keeps them agreeing.
WILDCARD_NAME = "component"
WILDCARD = f"{{{WILDCARD_NAME}}}"
WILDCARD_RE = re.compile(r"\{\s*" + WILDCARD_NAME + r"\s*\}", re.IGNORECASE)


@dataclass
class Verdict:
    ok: bool
    errors: list[str] = field(default_factory=list)
    tables: list[str] = field(default_factory=list)


class Unreadable(Exception):
    """The SQL does not parse, so there is nothing to lay out."""


# What `rule_schema.WILDCARD` becomes while the query is parsed for layout:
# an identifier sqlglot carries through untouched, in a spelling no column or
# table of ours could collide with. The braces are not SQL, so formatting a
# rule that uses the wildcard means standing something in for it and putting
# it back - the rule is stored as it was written, wildcard and all.
STANDIN = "charlie_component_standin"


def format_sql(sql: str) -> str:
    """The same query, laid out: keywords upper, one clause per line.

    sqlglot prints it from the parse tree, so this is the query as the engine
    that checks the rule reads it - not a guess made with a regular
    expression. Anything it cannot parse raises, because a formatter that
    guesses at broken SQL hands back something the author did not write.
    """
    text = (sql or "").strip()
    if not text:
        return ""
    stood_in = WILDCARD_RE.sub(STANDIN, text)
    try:
        laid_out = sqlglot.transpile(
            stood_in, read="postgres", write="postgres", pretty=True, identify=False
        )
    except (ParseError, sqlglot.errors.TokenError, sqlglot.errors.UnsupportedError) as err:
        message = str(err).splitlines()[0]
        raise Unreadable(
            f"It does not parse as PostgreSQL, so it cannot be laid out: {message}"
        ) from err
    if len(laid_out) != 1:
        raise Unreadable("Write exactly one statement.")
    return str(laid_out[0]).replace(STANDIN, WILDCARD)


# How much of the query to quote back around the token the parser gave up
# on. Enough to recognise the place, short enough to read in a verdict.
BEFORE = 48
AFTER = 24

# sqlglot names the construct it was building with the Python class that
# holds it - `<class 'sqlglot.expressions.core.And'>` - which is the engine
# talking to itself. The word in it is the one the author typed.
_CLASS = re.compile(r"<class '[\w.]*\.(\w+)'>")


def unparseable(err: ParseError) -> str:
    """A parse failure in the words the author needs: where it gave up, on
    what, and the text it was reading there.

    The line and column are into the SQL the parser saw, which is not quite
    the SQL anybody typed - the bind variables are filled in and
    `{component}` stands for a table (`charlie.services.binds`), so every
    column after the first of them has moved. Quoting the text back is what
    makes the number usable: the author reads what the parser choked on
    instead of counting characters in a string nobody is looking at.
    """
    first = err.errors[0] if err.errors else {}
    if not first:
        return "It does not parse as PostgreSQL."
    where = f" (line {first.get('line')}, column {first.get('col')})"
    said = _CLASS.sub(lambda m: m.group(1).upper(), str(first.get("description") or "")).rstrip(".")
    before = str(first.get("start_context") or "")
    token = str(first.get("highlight") or "")
    after = str(first.get("end_context") or "")
    read = " ".join(
        f"{'...' if len(before) > BEFORE else ''}{before[-BEFORE:]}{token}"
        f"{after[:AFTER]}{'...' if len(after) > AFTER else ''}".split()
    )
    # Not twice: sqlglot's own sentence often ends with the same word.
    at = "" if not token.strip() or said.endswith(token.strip()) else f", at {token.strip()}"
    return f"It does not parse as PostgreSQL{where}: {said}{at}, reading: {read}"


def check(sql: str) -> Verdict:
    text = (sql or "").strip()
    if not text:
        return Verdict(False, ["The SQL is empty."])
    if len(text) > MAX_SQL_LENGTH:
        return Verdict(False, [f"The SQL is longer than {MAX_SQL_LENGTH} characters."])
    try:
        statements = [s for s in sqlglot.parse(text, read="postgres") if s is not None]
    except ParseError as err:
        return Verdict(False, [unparseable(err)])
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
