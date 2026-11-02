"""Writing a validation rule from plain English, and proving it before it is
offered (the Rules library's NLP tab).

The assistant already turns a requirement into SQL and verifies it against
the component's schema. That catches an invented column; it does not catch
SQL that parses, names only real columns, and still will not run - a cast
PostgreSQL refuses, a regular expression with a bad class, an aggregate
without its GROUP BY. Those only show up when the query is executed.

So each answer is run here, in the same read-only sandbox a real run uses,
against **test rows built from the component's own schema**: the staging
table and every reference table it may read, each with a few rows of the
right types. Running against empty tables would prove the names are real and
nothing else - a predicate is only exercised when there is something for it
to be true of.

What comes back from that test is fed to the same model as the next
message - the SQL it wrote, and exactly what went wrong - and it tries
again. That is the loop: one model, corrected with its own errors, for as
many rounds as it is given.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import Engine

from charlie.services import rule_schema, sandbox
from charlie.services.rule_schema import Column, RuleSchema, Table, Verification

# How many rows each table is given. Enough that a rule can tell rows apart,
# few enough that the sandbox answers instantly.
ROWS = 6
# Real staging data holds both kinds of missing: a column the file left
# empty, and one that was never there at all. A required-value check is
# supposed to catch both (`col IS NULL OR btrim(col) = ''`), so the test
# rows contain one of each - a rule that handles only NULL then flags one
# row where it should flag two, and that shows.
BLANK_ROW = 2
NULL_ROW = 3
SAMPLE_DATE = date(2026, 1, 15)


@dataclass
class Round:
    """One pass at the model, as the tab shows it."""

    attempt: int
    model: str
    sql: str
    explanation: str
    ok: bool
    errors: list[str] = field(default_factory=list)
    # How many of the test rows the query flagged, once it ran.
    findings: int | None = None


def _value(column: Column, row: int) -> Any:
    """A plausible value of the column's own type.

    Values are derived from the column name so a join between a staging
    column and the reference table it points at actually matches on some
    rows and not others: a rule that checks "this code exists" is then
    exercised both ways rather than trivially passing.
    """
    if column.name == "line_number":
        return row + 1  # never missing: it is what a finding points at
    if row == NULL_ROW:
        return None
    kind = column.type.lower()
    if kind.startswith("numeric"):
        return Decimal(row + 1)
    if kind == "date":
        return SAMPLE_DATE + timedelta(days=row)
    if kind == "boolean":
        return row % 2 == 0
    if row == BLANK_ROW:
        return ""
    # Codes repeat across tables so joins land; row 0 and 1 share a value
    # with the reference rows, later ones do not.
    return f"{column.name.upper()[:12]}_{row % 3}"


def sample(table: Table, rows: int = ROWS) -> sandbox.Staged:
    """Test rows for one table, of the types the table declares."""
    return sandbox.Staged(
        table,
        [{c.name: _value(c, row) for c in table.columns} for row in range(rows)],
    )


def test_data(schema: RuleSchema) -> list[sandbox.Staged]:
    """Every table a rule for this component may read, with rows in it."""
    return [sample(t) for t in schema.tables]


def test_sql(
    engine: Engine, sql: str, schema: RuleSchema, limits: sandbox.Limits
) -> tuple[Verification, int | None]:
    """Verify the SQL, then run it against test rows of the schema's own
    shape. Anything that goes wrong comes back as an error the model can
    read: these strings are handed straight back to it."""
    # The model is shown this component's tables and names them, but a rule
    # the author had already written with the wildcard comes back through
    # here too, so it is filled in before anything parses or runs it.
    sql = rule_schema.expand(sql, schema)
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        return verdict, None
    outcome = sandbox.run(engine, test_data(schema), {"rule": sql}, limits)["rule"]
    if not outcome.ok:
        verdict.ok = False
        verdict.errors.append(f"It does not run: {outcome.error}")
        return verdict, None
    if "line_number" not in [c.lower() for c in outcome.columns]:
        # Every finding has to point at a line of the file, or the person
        # loading it cannot act on it. This is a rule of the house, and the
        # model is told so rather than being left to guess.
        verdict.ok = False
        verdict.errors.append(
            "It ran, but it does not select line_number. Every finding must name the "
            f"line it came from; it returned {', '.join(outcome.columns) or 'nothing'}."
        )
    return verdict, outcome.total


class Tester:
    """The check the assistant's repair loop calls each round, remembering
    what each round found.

    A plain function would do for the pass/fail, but how many of the test
    rows a query flagged is worth showing beside it - a rule that flags all
    six, or none of them, usually means the predicate is inverted even
    though the SQL runs. The loop only needs the verdict, so that is what
    `__call__` returns, and the counts are collected here alongside.
    """

    def __init__(self, engine: Engine, schema: RuleSchema, limits: sandbox.Limits) -> None:
        self._engine, self._schema, self._limits = engine, schema, limits
        self.rows = ROWS
        self.findings: list[int | None] = []

    def __call__(self, sql: str) -> Verification:
        verdict, found = test_sql(self._engine, sql, self._schema, self._limits)
        self.findings.append(found)
        return verdict
