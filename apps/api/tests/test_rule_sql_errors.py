"""What the SQL check says when a rule names a table that is not there.

Refusing the save is the easy half. The hard half is that the author is a
Fusion consultant and the database is PostgreSQL, so the names they reach
for are not always names at all: `dual` is Oracle's one-row table, written
by reflex at the end of a SELECT, and answering it with a list of the tables
that are here helps nobody who was never after a table. These check that the
habit gets an answer it can be acted on, and that the ordinary unknown table
still gets the list.
"""

from charlie.services import rule_schema
from tests.test_runs import person_schema


def portable() -> rule_schema.RuleSchema:
    """A rule written above one component, which is where the reference
    tables are in scope and the staging table is called `staging`."""
    return rule_schema.build_portable("any component of Worker", "Core HR", [])


def test_from_dual_is_told_that_postgresql_wants_no_from_at_all() -> None:
    verdict = rule_schema.verify("SELECT 1 FROM dual", portable())
    assert not verdict.ok
    (error,) = verdict.errors
    # The fix, not the inventory: there is nothing to put in dual's place.
    assert "no need for one" in error
    assert "SELECT stands without a FROM" in error
    assert "Available:" not in error
    # And where the rule was meant to read the rows being loaded, the table
    # that holds them is named.
    assert "staging" in error


def test_the_habit_is_caught_however_it_is_spelt() -> None:
    """Unquoted PostgreSQL folds to lower case, and a consultant who came
    from SQL*Plus may well have typed it in capitals."""
    for sql in ["SELECT 1 FROM DUAL", 'SELECT 1 FROM "dual"', "SELECT 1 FROM Dual"]:
        verdict = rule_schema.verify(sql, portable())
        assert not verdict.ok, sql
        assert "no need for one" in verdict.errors[0], sql


def test_a_select_with_no_from_is_what_it_asks_for_and_saves() -> None:
    """The advice has to be advice that works."""
    verdict = rule_schema.verify("SELECT 1", portable())
    assert verdict.ok
    # It flags nothing, which is said as a warning and not as a refusal.
    assert any("reads no table" in w for w in verdict.warnings)


def test_an_ordinary_unknown_table_still_gets_the_list() -> None:
    """The special case is one word wide: everything else is a typo, and for
    a typo the tables that are here are exactly the help wanted."""
    verdict = rule_schema.verify("SELECT 1 FROM hcm_wrker", person_schema())
    assert not verdict.ok
    (error,) = verdict.errors
    assert "does not exist here" in error and "Available:" in error
