"""A run carries the reference data its checks read, and no more.

The pod's reference tables are a JSON document each, some of them large. A
run used to fetch every one the pod had loaded, turn every row into Python
values and insert all of it into the schema the run executes in - whether or
not a single check named any of it. On a pod with real reference data that
was most of the time a Validate took, spent on tables nothing looked at.

`verify` already works out which reference tables each rule reads, so the run
knows before it stages anything. What a rule is *allowed* to read has not
moved: a rule naming a table the pod has not loaded is still skipped for that
reason, which is why what is available and what is staged are two questions
here rather than one list.
"""

from collections.abc import Collection
from typing import Any

from charlie.models import CheckStatus
from charlie.services import sandbox, validation
from charlie.services.rule_schema import Table
from tests.test_runs import LIMITS, person_schema, staged_people

READS_NOTHING = 'SELECT line_number FROM "PersonName" WHERE btrim("LastName") = \'\''
READS_LEGISLATION = (
    'SELECT line_number FROM "PersonName" p '
    "WHERE NOT EXISTS (SELECT 1 FROM ref_legislation l "
    'WHERE l.legislation_code = p."PersonNumber")'
)


class Pod:
    """Reference data the pod holds, counting what it is asked to stage."""

    def __init__(self, schema: Any) -> None:
        self.tables: dict[str, Table] = {t.name: t for t in schema.references}
        self.asked: list[Collection[str]] = []

    def reference(self) -> validation.Reference:
        return validation.Reference(frozenset(self.tables), self.stage)

    def stage(self, wanted: Collection[str]) -> list[sandbox.Staged]:
        self.asked.append(sorted(wanted))
        return [sandbox.Staged(self.tables[name], []) for name in wanted if name in self.tables]


def run(engines: dict[str, Any], sql: str, pod: Pod) -> validation.Outcome:
    return validation.execute(
        engines["app"],
        person_schema(),
        validation.Staging(records=3, customer=staged_people()),
        [validation.RuleToRun(7, "A rule", sql)],
        LIMITS,
        built_in=False,
        references=pod.reference(),
    )


def test_a_run_stages_nothing_for_a_rule_that_reads_no_reference_table(
    engines: dict[str, Any],
) -> None:
    pod = Pod(person_schema())
    assert pod.tables  # the pod holds several, and none of them is wanted

    outcome = run(engines, READS_NOTHING, pod)

    assert outcome.checks[0].status is not CheckStatus.error
    assert pod.asked == [[]]


def test_a_run_stages_the_one_table_its_rule_reads(engines: dict[str, Any]) -> None:
    pod = Pod(person_schema())

    outcome = run(engines, READS_LEGISLATION, pod)

    assert outcome.checks[0].status is not CheckStatus.error, outcome.checks[0].message
    assert pod.asked == [["ref_legislation"]]
    # The others are still there to be read - they were simply not read.
    assert "ref_lookup" in pod.reference().available


def test_a_rule_reading_a_table_the_pod_has_not_loaded_is_still_skipped(
    engines: dict[str, Any],
) -> None:
    """The question staging now answers is "what is read", not "what is
    there": a rule is skipped on what the pod holds, as it always was."""
    empty = Pod(person_schema())
    empty.tables = {}

    outcome = run(engines, READS_LEGISLATION, empty)

    check = outcome.checks[0]
    assert check.status is CheckStatus.skipped
    assert "ref_legislation" in check.message
    # Nothing was staged, because nothing ran.
    assert empty.asked == [[]]
