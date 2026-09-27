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
)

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
    tables = sorted({t.name for t in tree.find_all(exp.Table) if t.name})
    return Verdict(True, tables=tables)
