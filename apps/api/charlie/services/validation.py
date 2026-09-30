"""Validate a component's transformed rows, and run its rules.

A run stages the rows (one per record, in .dat order) as the component's
`stg_<component>` table and runs a list of checks against it:

* **Validate** starts with the HDL checks every load needs: required
  attributes are filled in, user keys are unique, and dates and numbers are
  readable. Then come the rules attached to the component.
* **Run rules** runs only the attached rules.

Rules are the approved ones attached and switched on in the workspace. A
common rule's SQL is generated for this component; a rule that reads
reference data (the built-in ref_* and hcm_* tables, and the rpt_* table each
library report fills, all loaded from the pod) is skipped until that data is
loaded.
"""

import re
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import Engine

from charlie.models import CheckStatus, RunStatus
from charlie.services import common_rules, rule_schema, sandbox
from charlie.services.rule_schema import Column, RuleSchema

ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
FIRST_RECORD_LINE = 2  # line 1 of the .dat is METADATA
TYPE_SAMPLE = 50


@dataclass
class RuleToRun:
    rule_id: int | None
    name: str
    sql: str | None  # None: a common rule with nothing to check here
    kind: str = ""


@dataclass
class Check:
    name: str
    status: CheckStatus
    rule_id: int | None = None
    findings: int = 0
    message: str = ""
    sql: str = ""
    columns: list[str] = field(default_factory=list)
    sample: list[list[str]] = field(default_factory=list)


@dataclass
class Outcome:
    status: RunStatus
    records: int
    checks: list[Check]

    @property
    def findings(self) -> int:
        return sum(c.findings for c in self.checks)


def _typed(value: str, column: Column) -> tuple[Any, bool]:
    """The cell as its column's type, and whether it read cleanly."""
    text = value.strip() if value else ""
    if not text:
        return None, True
    if column.data_type == "DATE":
        if ISO_DATE.match(text):
            try:
                return date.fromisoformat(text), True
            except ValueError:
                pass
        return None, False
    if column.data_type == "NUMBER":
        try:
            number = Decimal(text.replace(",", ""))
        except InvalidOperation:
            return None, False
        return (number, True) if number.is_finite() else (None, False)
    return value, True


@dataclass
class Staging:
    staged: sandbox.Staged
    unreadable: list[list[str]]  # [line, attribute, value]
    unreadable_count: int


def stage(schema: RuleSchema, headers: list[str], rows: list[list[str]], load_id: str) -> Staging:
    """The transformed rows as the staging table's rows."""
    by_attribute = {c.attribute: c for c in schema.staging.columns if c.attribute}
    position = {h: i for i, h in enumerate(headers)}
    out: list[dict[str, Any]] = []
    unreadable: list[list[str]] = []
    count = 0
    for index, raw in enumerate(rows):
        line = index + FIRST_RECORD_LINE
        record: dict[str, Any] = {"line_number": line, "load_id": load_id}
        for attribute, column in by_attribute.items():
            at = position.get(attribute)
            cell = raw[at] if at is not None and at < len(raw) else ""
            value, ok = _typed(cell, column)
            if not ok:
                count += 1
                if len(unreadable) < TYPE_SAMPLE:
                    unreadable.append([str(line), attribute, cell])
            record[column.name] = value
        out.append(record)
    return Staging(sandbox.Staged(schema.staging, out), unreadable, count)


BUILT_IN = {
    "required_populated": "Required attributes are filled in",
    "keys_unique": "User keys are unique",
}


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _types_check(staging: Staging) -> Check:
    if not staging.unreadable_count:
        return Check("Dates and numbers are readable", CheckStatus.passed, message="All readable.")
    return Check(
        "Dates and numbers are readable",
        CheckStatus.failed,
        findings=staging.unreadable_count,
        message=(
            f"{_plural(staging.unreadable_count, 'value')} can't be read as its type "
            "(dates must be YYYY-MM-DD)."
        ),
        columns=["line_number", "attribute", "value"],
        sample=staging.unreadable,
    )


def execute(
    engine: Engine,
    schema: RuleSchema,
    staging: Staging,
    rules: list[RuleToRun],
    limits: sandbox.Limits,
    *,
    built_in: bool,
    references: list[sandbox.Staged] | None = None,
) -> Outcome:
    """Runs the checks. `references` are the reference tables the pod has
    data for; a rule reading any other reference table is skipped."""
    references = references or []
    loaded = {r.table.name for r in references}
    checks: list[Check] = []
    queries: dict[str, str] = {}
    pending: dict[str, Check] = {}

    def queue(check: Check, sql: str) -> None:
        key = f"q{len(queries)}"
        check.sql = sql
        queries[key] = sql
        pending[key] = check
        checks.append(check)

    if built_in:
        attached_kinds = {r.kind for r in rules if r.kind}
        for kind, name in BUILT_IN.items():
            sql = common_rules.sql_for(kind, schema.staging)
            if sql and kind not in attached_kinds:  # an attached copy reports it instead
                queue(Check(name, CheckStatus.passed), sql)
        checks.append(_types_check(staging))

    for rule in rules:
        if rule.sql is None:
            checks.append(
                Check(
                    rule.name,
                    CheckStatus.skipped,
                    rule.rule_id,
                    message="Nothing for this rule to check on this component.",
                )
            )
            continue
        verdict = rule_schema.verify(rule.sql, schema)
        if not verdict.ok:
            checks.append(
                Check(
                    rule.name,
                    CheckStatus.error,
                    rule.rule_id,
                    message=" ".join(verdict.errors),
                    sql=rule.sql,
                )
            )
        elif set(verdict.references) - loaded:
            missing = sorted(set(verdict.references) - loaded)
            checks.append(
                Check(
                    rule.name,
                    CheckStatus.skipped,
                    rule.rule_id,
                    message=(
                        f"Reads {', '.join(missing)}: reference data from the pod isn't loaded yet."
                    ),
                    sql=rule.sql,
                )
            )
        else:
            queue(Check(rule.name, CheckStatus.passed, rule.rule_id), rule.sql)

    staged = [staging.staged, *references]
    for key, result in sandbox.run(engine, staged, queries, limits).items():
        check = pending[key]
        if not result.ok:
            check.status, check.message = CheckStatus.error, result.error
        elif result.total:
            check.status, check.findings = CheckStatus.failed, result.total
            check.columns, check.sample = result.columns, result.sample
            check.message = f"{_plural(result.total, 'record')} flagged."
        else:
            check.message = "Nothing flagged."

    failed = any(c.status in (CheckStatus.failed, CheckStatus.error) for c in checks)
    return Outcome(
        RunStatus.failed if failed else RunStatus.passed, len(staging.staged.rows), checks
    )


def test_rule(
    engine: Engine, sql: str, schema: RuleSchema, limits: sandbox.Limits
) -> rule_schema.Verification:
    """Verify the SQL, then run it against empty copies of every table it may
    read, so a wrong column or type fails here rather than in a real run."""
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        return verdict
    staged = [sandbox.Staged(t) for t in schema.tables]
    result = sandbox.run(engine, staged, {"rule": sql}, limits)["rule"]
    if not result.ok:
        verdict.ok = False
        verdict.errors.append(f"It doesn't run: {result.error}")
    return verdict
