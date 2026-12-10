"""SQL for the built-in common rules.

A component rule names its columns, so it only fits the component it was
written for. A common rule is written against the *shape* of a staging table
("every required attribute is filled in"), so its SQL is generated from the
component's own schema each time it runs, and always names real columns.

Every name it writes goes in as a rule has to write it
(`rule_schema.sql_name`): the table is the component's own name and the
columns the attributes', as HDL spells them, so nearly all of them are
quoted. The reason beside each part names its columns unquoted, because a
reason's `{token}` is matched by name rather than read as SQL
(`charlie.services.reasons`).

A kind generates one *part* per thing it has to say. "Required Values" splits
into a check per required attribute and "Lookup Validation" into a check per
attribute the pod binds to a lookup, because the reason a record is handed
back has to name the column that is wrong and the value that is in it - one
check over every required column at once can only say that something on the
line is blank. The kinds that are about the table rather than a column
("user keys are unique") stay a single part.
"""

from collections.abc import Callable, Collection
from dataclasses import dataclass

from charlie.services import rule_schema
from charlie.services.rule_schema import Column, Table, sql_name

# The kind that checks a value against the lookup the pod binds its attribute
# to. Unlike the other kinds it needs data from outside the staging table, so
# it is generated apart from `GENERATORS`.
LOOKUP_KIND = "lookup_values"


@dataclass(frozen=True)
class Part:
    """One check a built-in rule makes for this component.

    `reason` is rendered per flagged record (`charlie.services.reasons`), so
    it is written the way a rule author writes one: a sentence in brackets,
    then the record's own value for the column it is about. The failed
    records workbook puts the rule's name in front of it.

    `subject` names what the part is about, and is what tells two checks of
    the same kind apart in a run - they carry the same name by design, so
    that the workbook reads the same whichever column flagged the record.
    """

    sql: str
    reason: str = ""
    subject: str = ""


# The permitted values the pod returned, staged for the lookup check.
#
# Spelt once, in `rule_schema`, because an authored rule may name this table
# too: the schema an author is shown, the DDL a model is given and the table
# a run stages are then the same table by construction rather than by two
# declarations agreeing. This check reads only `attribute_name` and `value`;
# the rest of the columns are there for rules people write themselves.
LOOKUPS = rule_schema.ATTRIBUTE_LOOKUPS


def _attributes(table: Table) -> list[Column]:
    return [c for c in table.columns if c.attribute]


def _is_text(column: Column) -> bool:
    return column.type.startswith("varchar")


def _blank(column: Column) -> str:
    col = sql_name(column.name)
    if _is_text(column):
        return f"{col} IS NULL OR btrim({col}) = ''"
    return f"{col} IS NULL"


def _subject(column: Column) -> str:
    """The column as an analyst names it: the HDL attribute where there is
    one, and the physical column for the flexfield slots that have no name
    of their own."""
    return column.attribute or column.name


def _required_populated(table: Table) -> list[Part]:
    """A part per required attribute, so the reason can name the one that is
    blank. A record missing two of them collects a line for each, which is
    what whoever fixes it has to deal with anyway."""
    return [
        Part(
            sql=(
                f"SELECT line_number, {sql_name(c.name)}\n"
                f"FROM {sql_name(table.name)}\nWHERE {_blank(c)}"
            ),
            reason=f"('{_subject(c)}' is required and cannot be empty) - {{{c.name}}}",
            subject=_subject(c),
        )
        for c in _attributes(table)
        if c.required
    ]


def _keys_unique(table: Table) -> list[Part]:
    """One part: a user key is its columns together, not each of them."""
    columns = [c for c in _attributes(table) if c.key]
    if not columns:
        return []
    keys = ", ".join(sql_name(c.name) for c in columns)
    named = ", ".join(_subject(c) for c in columns)
    values = " / ".join(f"{{{c.name}}}" for c in columns)
    return [
        Part(
            sql=(
                f"SELECT min(line_number) AS line_number, {keys}, count(*) AS occurrences\n"
                f"FROM {sql_name(table.name)}\nGROUP BY {keys}\nHAVING count(*) > 1"
            ),
            reason=f"(the user key {named} is used by more than one record) - {values}",
            subject=named,
        )
    ]


def _no_surrounding_whitespace(table: Table) -> list[Part]:
    return [
        Part(
            sql=(
                f"SELECT line_number, {sql_name(c.name)}\nFROM {sql_name(table.name)}\n"
                f"WHERE {sql_name(c.name)} <> btrim({sql_name(c.name)})"
            ),
            reason=f"('{_subject(c)}' has a space before or after its value) - {{{c.name}}}",
            subject=_subject(c),
        )
        for c in _attributes(table)
        if _is_text(c)
    ]


def _dates_not_future(table: Table) -> list[Part]:
    return [
        Part(
            sql=(
                f"SELECT line_number, {sql_name(c.name)}\nFROM {sql_name(table.name)}\n"
                f"WHERE {sql_name(c.name)} > CURRENT_DATE"
            ),
            reason=f"('{_subject(c)}' is a date in the future) - {{{c.name}}}",
            subject=_subject(c),
        )
        for c in _attributes(table)
        if c.type == "date"
    ]


def lookup_values(table: Table, lookups: Collection[str]) -> list[Part]:
    """A part per attribute the pod binds to a lookup.

    The permitted values are staged as `LOOKUPS`, so the test is the same
    whether one lookup holds six values or forty thousand: the value has to
    appear against this attribute's name. A blank is left to the required
    check - "not filled in" and "not a permitted value" are different things
    to say, and saying both about one empty cell helps nobody.

    `lookups` names the attributes the pod answered for. An attribute it does
    not name has no permitted set here, so nothing is checked for it rather
    than every one of its values being called wrong.
    """
    wanted = {name.lower() for name in lookups}
    return [
        Part(
            sql=_lookup_sql(table, c),
            reason=f"(Invalid lookup value for {_subject(c)}) - {{{c.name}}}",
            subject=_subject(c),
        )
        for c in _attributes(table)
        if _is_text(c) and _subject(c).lower() in wanted
    ]


def _lookup_sql(table: Table, column: Column) -> str:
    """The test for one column. Built by hand like the rest of this module:
    the names are the catalog's and the registry's, never a request's, the
    one literal is escaped, and the sandbox runs it read-only as its own
    role."""
    col, tbl = sql_name(column.name), sql_name(table.name)
    return (
        f"SELECT line_number, {col}\nFROM {tbl}\n"  # noqa: S608
        f"WHERE {col} IS NOT NULL AND btrim({col}) <> ''\n"
        f"  AND NOT EXISTS (\n"
        f"    SELECT 1 FROM {LOOKUPS.name} l\n"
        f"    WHERE l.attribute_name = '{_quoted(_subject(column))}'\n"
        f"      AND l.value = {tbl}.{col}\n"
        f"  )"
    )


def _quoted(value: str) -> str:
    """A literal for the generated SQL. Attribute names come from the catalog
    and hold no quotes, but the SQL is built by hand and this is not the place
    to rely on that."""
    return value.replace("'", "''")


GENERATORS: dict[str, Callable[[Table], list[Part]]] = {
    "required_populated": _required_populated,
    "keys_unique": _keys_unique,
    "no_surrounding_whitespace": _no_surrounding_whitespace,
    "dates_not_future": _dates_not_future,
}


def parts_for(kind: str, staging: Table, lookups: Collection[str] = ()) -> list[Part]:
    """Every check this kind makes for this component; empty when it has
    nothing of its kind to check here."""
    if kind == LOOKUP_KIND:
        return lookup_values(staging, lookups)
    generator = GENERATORS.get(kind)
    return generator(staging) if generator else []
