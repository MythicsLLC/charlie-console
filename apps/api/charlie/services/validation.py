"""Validate a component's transformed rows, and run its rules.

The rows are already in the component's `stg_<component>` table, in the
workspace's own schema (`charlie.services.staging`), so a run reads them where
they stand rather than staging a copy of them. It runs a list of checks:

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

from dataclasses import dataclass, field

from sqlalchemy import Engine

from charlie.models import CheckStatus, RunStatus
from charlie.services import common_rules, rule_schema, sandbox
from charlie.services.rule_schema import RuleSchema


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


@dataclass
class Staging:
    """What a run has to know about the rows it is checking.

    The rows are in the workspace's own table already
    (`charlie.services.staging`), so nothing here holds them: `customer` names
    that table and the run reads it through a view. On a database without
    schemas the same field carries a copy of the rows instead.
    """

    records: int
    unreadable_count: int = 0
    unreadable: list[list[str]] = field(default_factory=list)
    # The component's staged rows: on PostgreSQL a `source` the run reads
    # through a view, and on SQLite a copy of the rows themselves.
    customer: sandbox.Staged | None = None

    @property
    def staged(self) -> list[sandbox.Staged]:
        return [self.customer] if self.customer is not None else []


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

    staged = [*staging.staged, *references]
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
    return Outcome(RunStatus.failed if failed else RunStatus.passed, staging.records, checks)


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
