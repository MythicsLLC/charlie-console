"""Validate a component's transformed rows, and run its rules.

The rows are already in the component's own table - `"PersonName"`, named
after the component - in the
workspace's own schema (`charlie.services.staging`), so a run reads them where
they stand rather than staging a copy of them. It runs a list of checks:

* **Validate** starts with the HDL checks every load needs: required
  attributes are filled in, every value the pod binds to a lookup is one of
  that lookup's permitted values, user keys are unique, and dates and numbers
  are readable. Then come the rules attached to the component.
* **Run rules** runs only the attached rules.

Each rule says what its findings mean. An **error** rejects the records it
flags: they are kept out of the .dat and the rest of the component loads
without them, which is what the console is for - one bad row must not hold
back the other nine thousand. A **warning** is reported and counted and
keeps nothing out. Either can be overruled by its rule (`include_in_dat`),
which on an error means "flag these and load them anyway"; a rule that keeps
records out reads back every line it flagged rather than a sample of them. A
rule may also carry a **reason**, which is rendered per flagged record
(`charlie.services.reasons`).

What still **fails a run** is therefore not "something was flagged". It is a
finding whose records would load anyway, and a check that could not run at
all: in the first the file would carry records the rule rejected, and in the
second nothing judged those rows, so none of them can be called passed. A run
that fails leaves the component unvalidated and out of every .dat.

Rules are the approved ones attached and switched on in the workspace. A
common rule's SQL is generated for this component; a rule that reads
reference data (the built-in ref_* and hcm_* tables, and the rpt_* table each
library report fills, all loaded from the pod) is skipped until that data is
loaded.
"""

from collections.abc import Callable, Collection
from dataclasses import dataclass, field

from sqlalchemy import Engine

from charlie.models import CheckStatus, RuleSeverity, RunStatus
from charlie.services import common_rules, rule_schema, sandbox, transform
from charlie.services import reasons as reason_text
from charlie.services.rule_schema import RuleSchema


@dataclass
class RuleToRun:
    rule_id: int | None
    name: str
    # None: a common rule with nothing to check here. A common rule that
    # checks several columns arrives as one `RuleToRun` per column, each
    # carrying its own SQL, reason and subject.
    sql: str | None
    kind: str = ""
    # What this one is about, where the rule is about more than one thing:
    # the attribute whose column it tests. It tells two checks of the same
    # rule apart in a run; the name they report under stays the rule's.
    subject: str = ""
    # The library's three settings for it, as the rule holds them. The
    # defaults are the cautious pair - an error that loads its records
    # anyway - because a caller that says nothing about a rule has said
    # nothing about leaving records out either; `execute` passes
    # include_in_dat=False for the built-ins it generates itself.
    severity: RuleSeverity = RuleSeverity.error
    include_in_dat: bool = True
    reason: str = ""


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
    severity: RuleSeverity = RuleSeverity.error
    include_in_dat: bool = True
    # The attribute this check is about, where its rule is about more than
    # one. It goes in the message, so two checks reporting under the same
    # name are told apart by what they looked at; it is not persisted.
    subject: str = ""
    # One rendered reason per row of `sample`, in the same order.
    reasons: list[str] = field(default_factory=list)
    # The rule's reason template, which the failed records workbook renders
    # against every flagged record rather than against the sample.
    reason: str = ""
    # Every line this check flagged, whatever its severity: what that
    # workbook is built from.
    flagged: list[int] = field(default_factory=list)
    # Those of them the .dat leaves out, which is all of them when the rule
    # says its records must not load and none of them when it does not.
    excluded: list[int] = field(default_factory=list)


@dataclass
class Outcome:
    status: RunStatus
    records: int
    checks: list[Check]

    @property
    def findings(self) -> int:
        return sum(c.findings for c in self.checks)

    @property
    def warnings(self) -> int:
        """Findings that do not stop the load."""
        return sum(c.findings for c in self.checks if c.status is CheckStatus.warned)

    @property
    def excluded(self) -> set[int]:
        """Lines this run keeps out of the .dat, from every check that does."""
        return {line for c in self.checks if not c.include_in_dat for line in c.excluded}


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
    # The same rows again under `rule_schema.PORTABLE`, for the rules that
    # are written for more than one component and so cannot name this one.
    # A second view over the same table, not a second copy of the rows.
    portable: sandbox.Staged | None = None

    @property
    def staged(self) -> list[sandbox.Staged]:
        return [s for s in (self.customer, self.portable) if s is not None]


@dataclass
class Reference:
    """The reference data a run may read.

    `available` is every reference table the pod has loaded, which is what
    decides whether a rule reading one of them runs or is skipped. `fetch` is
    how the few the checks turn out to read are staged.

    The two are apart because they used to be one list of staged rows: a run
    fetched every table the pod held, turned every row into Python values and
    inserted all of it into the run's own schema, whether or not a single
    check named it. On a pod with real reference data that was most of what a
    run did, and all of it for nothing.
    """

    available: frozenset[str] = frozenset()
    fetch: Callable[[Collection[str]], list[sandbox.Staged]] = lambda _: []

    @classmethod
    def of(cls, staged: list[sandbox.Staged]) -> "Reference":
        """Reference data already in hand, for a caller with nothing to defer."""
        return cls(
            frozenset(s.table.name for s in staged),
            lambda wanted: [s for s in staged if s.table.name in wanted],
        )


# The kinds Validate runs of its own accord, and the name each one reports
# under. A kind makes one check per column it is about
# (`charlie.services.common_rules`), and every one of them carries this name:
# the column is in the check's message and in the reason it gives for each
# record, and the name is what the failed records workbook puts in front of
# that reason.
#
# Lookup Validation was here and is not any more. It is a library rule and
# runs because it is attached, like the rules people write: a check that ran
# whether or not anybody had attached it was a check nobody could read in the
# Rules step, set to warn, or turn off for a workspace that had a reason to.
# Every component that joins a workspace is given it, and a0054 gave it to
# the ones that joined before, so the check is made where it was made before
# (`charlie.services.built_ins`).
BUILT_IN = {
    "required_populated": "Required Values",
    "keys_unique": "User keys are unique",
}


def _plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def _said(check: "Check", message: str) -> str:
    """The check's message, named by what it looked at. A rule that makes one
    check per column reports every one of them under the rule's name, so
    without this a run would show the same line several times over."""
    return f"{check.subject}: {message}" if check.subject else message


def _types_check(staging: Staging) -> Check:
    """The one failure that still stops a component.

    Every other check names the lines it flagged and the file is built
    without them. This one is counted at transform time and kept as a sample
    of fifty (`staging.SAMPLE`), so on a bad workbook it cannot say which
    records it failed - and leaving records out needs the list, not the
    count. It keeps `include_in_dat`, so it fails the run the way it always
    did: the dates have to be made readable, not loaded around.
    """
    if not staging.unreadable_count:
        return Check("Dates and numbers are readable", CheckStatus.passed, message="All readable.")
    return Check(
        "Dates and numbers are readable",
        CheckStatus.failed,
        findings=staging.unreadable_count,
        message=(
            f"{_plural(staging.unreadable_count, 'value')} can't be read as its type "
            f"(dates must be {transform.HDL_DATE})."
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
    references: Reference | None = None,
    lookups: Collection[str] = (),
) -> Outcome:
    """Runs the checks. `references` is the reference data the pod has
    loaded; a rule reading a table it has not got is skipped, and only the
    tables the checks really read are staged into the run.

    `lookups` names the attributes the pod binds to a lookup and has values
    for, and `references` carries those values as `common_rules.LOOKUPS`.
    Both are empty when the pod has loaded no lookup report, and the lookup
    check then makes no checks rather than calling every value wrong."""
    references = references or Reference()
    loaded = set(references.available)
    checks: list[Check] = []
    queries: dict[str, str] = {}
    pending: dict[str, Check] = {}
    # The reference tables the checks about to run actually read. Every one
    # the pod holds used to be copied into the run's schema whether or not a
    # single check named it - a CREATE TABLE and an INSERT of every row, per
    # run, for data nobody was going to look at. `verify` already works out
    # which tables each rule reads, so the run can carry those and leave the
    # rest where they are. What a rule is *allowed* to read is unchanged:
    # `loaded` is still everything the pod has, so a rule reading something
    # unloaded is skipped for that reason and not for this one.
    needed: set[str] = set()

    # Every check's flagged lines are wanted, not a sample of them: the .dat
    # is built from what some of them say, and the failed records workbook
    # from all of them. It costs a second pass over the checks that flagged
    # something, and nothing at all over a clean run.
    want_lines: set[str] = set()

    def queue(check: Check, sql: str) -> None:
        key = f"q{len(queries)}"
        check.sql = sql
        queries[key] = sql
        pending[key] = check
        checks.append(check)
        want_lines.add(key)

    if built_in:
        attached_kinds = {r.kind for r in rules if r.kind}
        for kind, name in BUILT_IN.items():
            if kind in attached_kinds:  # an attached copy reports it instead
                continue
            for part in common_rules.parts_for(kind, schema.staging, lookups):
                queue(
                    Check(
                        name,
                        CheckStatus.passed,
                        subject=part.subject,
                        reason=part.reason,
                        # A record HDL itself would reject - no mandatory
                        # value, a lookup the pod does not hold, a duplicate
                        # user key - is a record the file is better off
                        # without. Every generated check names its lines
                        # (`common_rules` selects line_number), so it can
                        # say which.
                        include_in_dat=False,
                    ),
                    part.sql,
                )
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
        # `{component}` filled in with this component's own table, here at the
        # edge of the run: everything below - what is verified, what the
        # sandbox executes, and what the run shows afterwards - is then the
        # one text, and no later reader has to know the wildcard exists.
        sql = rule_schema.expand(rule.sql, schema)
        verdict = rule_schema.verify(sql, schema)
        if not verdict.ok:
            checks.append(
                Check(
                    rule.name,
                    CheckStatus.error,
                    rule.rule_id,
                    message=" ".join(verdict.errors),
                    sql=sql,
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
                    sql=sql,
                )
            )
        else:
            needed.update(verdict.references)
            queue(
                Check(
                    rule.name,
                    CheckStatus.passed,
                    rule.rule_id,
                    severity=rule.severity,
                    include_in_dat=rule.include_in_dat,
                    subject=rule.subject,
                    reason=rule.reason,
                ),
                sql,
            )

    staged = [*staging.staged, *references.fetch(needed)]
    for key, result in sandbox.run(engine, staged, queries, limits, want_lines).items():
        check = pending[key]
        if not result.ok:
            check.status, check.message = CheckStatus.error, result.error
        elif result.total:
            check.findings = result.total
            check.columns, check.sample = result.columns, result.sample
            check.status = (
                CheckStatus.warned if check.severity is RuleSeverity.warning else CheckStatus.failed
            )
            check.message = _said(check, f"{_plural(result.total, 'record')} flagged.")
            check.flagged = result.lines
            if check.reason:
                check.reasons = [
                    reason_text.render(check.reason, check.columns, row, schema.staging)
                    for row in check.sample
                ]
            if not check.include_in_dat:
                _exclusion(check, result)
        else:
            check.message = _said(check, "Nothing flagged.")

    return Outcome(_verdict(checks), staging.records, checks)


def _verdict(checks: list[Check]) -> RunStatus:
    """Passed, or failed - see the module docstring for which is which.

    A failure whose records the file leaves out is not a reason to stop. The
    whole point of leaving them out is that everything else can go, and a run
    that failed over them would clear `validated_at` and take the component
    out of the file altogether, records and all.
    """
    return (
        RunStatus.failed
        if any(
            check.status is CheckStatus.error
            or (check.status is CheckStatus.failed and check.include_in_dat)
            for check in checks
        )
        else RunStatus.passed
    )


def _exclusion(check: Check, result: sandbox.Outcome) -> None:
    """The lines this check keeps out of the .dat, or why it cannot say.

    A rule that rejects its failures has to name the records it failed, and
    `line_number` is how the .dat is built: a run that could not read them
    would leave records in the file that the rule rejected, which is worse
    than refusing the rule. So the check errors instead, and says what to fix.
    An errored check fails the run, so nothing loads on a rule nobody can
    act on.
    """
    if sandbox.LINE not in result.columns:
        check.status = CheckStatus.error
        check.message = (
            f"This rule rejects the records it flags, so it has to be able to name "
            f"them: return {sandbox.LINE}. Add it to the SELECT, or make it a warning."
        )
        check.columns, check.sample, check.reasons = [], [], []
        check.flagged = []
        return
    if result.lines_capped:
        check.status = CheckStatus.error
        check.message = _said(
            check,
            f"{_plural(result.total, 'record')} flagged: more than "
            f"{sandbox.LINES_CAP:,} cannot be kept out of the .dat one by one. "
            "Fix the data at source.",
        )
        return
    check.excluded = result.lines
    kept = _plural(len(result.lines), "record")
    # Through `_said`, like every other message a check gives: the built-in
    # checks all come through here now, and a run that said "1 record left
    # out" four times over would not say which column each one was about.
    check.message = _said(
        check, f"{_plural(result.total, 'record')} flagged; {kept} left out of the .dat."
    )


def test_rule(
    engine: Engine, sql: str, schema: RuleSchema, limits: sandbox.Limits
) -> rule_schema.Verification:
    """Verify the SQL, then run it against empty copies of every table it may
    read, so a wrong column or type fails here rather than in a real run."""
    sql = rule_schema.expand(sql, schema)
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        return verdict
    staged = [sandbox.Staged(t) for t in schema.tables]
    result = sandbox.run(engine, staged, {"rule": sql}, limits)["rule"]
    if not result.ok:
        verdict.ok = False
        verdict.errors.append(f"It doesn't run: {result.error}")
    return verdict
