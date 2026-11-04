"""Why a record was flagged, in the words the rule's author wrote.

A rule's SQL says which records are wrong. It does not say why in a sentence
an analyst can hand to the customer, and "12 records flagged" is not something
anyone can act on. The reason is that sentence: free text in which
`{person_number}` stands for that column's value in the flagged record, so one
template written once renders one line per record.

A template names the staging table's columns, which is what the SQL beside it
names - and since a column is named after its attribute, that is the one word
an analyst already knows. Every spelling of it is taken, so no habit is wrong
and the quotes SQL needs are not wanted here: `{PersonName.PersonNumber}` as
the editor offers it, table and column the way SQL reads them; `{PersonNumber}`
on its own; `{person_number}`, in whatever case it was typed; and the two names
the query may have read the table by, `{staging.PersonNumber}` and
`{component.PersonNumber}`. Anything else is refused when the rule is saved,
rather than rendering as a puzzle in a run three weeks later.
"""

import re

from charlie.services.rule_schema import PORTABLE, WILDCARD_NAME, Column, Table

# `{AttributeName}`. Nothing nests, and a brace left on its own is left alone:
# a reason is a sentence, not an expression.
TOKEN = re.compile(r"\{([^{}]*)\}")
BLANK = "(blank)"  # an attribute the record leaves empty, as the UI shows it
UNKNOWN = "?"  # the rule's SQL does not return it, so the run cannot say

LIMIT = 500


def names(template: str) -> list[str]:
    """The attribute names the template asks for, in the order they appear."""
    out: list[str] = []
    for raw in TOKEN.findall(template):
        name = raw.strip()
        if name and name not in out:
            out.append(name)
    return out


def _column(name: str, table: Table) -> Column | None:
    """The table's column a template's name refers to.

    Three spellings are accepted: `{PersonName.PersonNumber}`, table and
    column as SQL reads them; `{PersonNumber}`, the column the author's own
    SQL names; and any case of either, because a reason is a sentence and not
    SQL: the name is matched without case and needs no quotes.

    A qualified name has to name this table - its own, `staging`, which is
    the same rows under the name a rule past one component reads them by, or
    `component`, the wildcard its SQL reads them by (`{component.LastName}`:
    the braces are the token's already). All three are the table in hand, and
    an author who wrote one of them in the query should not be told off for
    writing it in the sentence. A reason that qualifies some other table is
    naming something this rule will never have in hand, and saying so when
    the rule is saved is the whole point of looking.
    """
    wanted = name.strip()
    if "." in wanted:
        prefix, _, wanted = wanted.rpartition(".")
        if prefix.strip().lower() not in {table.name.lower(), PORTABLE, WILDCARD_NAME}:
            return None
    lowered = wanted.lower()
    for column in table.columns:
        if column.name.lower() == lowered:
            return column
        if column.attribute and column.attribute.lower() == lowered:
            return column
    return None


def column_for(name: str, table: Table) -> str:
    """The column a template's name refers to, or "" if there is no such thing."""
    found = _column(name, table)
    return found.name if found else ""


def unknown(template: str, table: Table) -> list[str]:
    """Names in the template that are not attributes of this component."""
    return [name for name in names(template) if not column_for(name, table)]


def absent(template: str, table: Table, output: set[str] | None) -> list[str]:
    """Names the component has but the rule's SQL does not return.

    `output` is what the SQL selects, or None when that cannot be read off the
    query (a `SELECT *`, or a column built in a subquery). None means no
    opinion: a run renders what it got and the rest reads as `?`.
    """
    if output is None:
        return []
    lowered = {name.lower() for name in output}
    return [
        name
        for name in names(template)
        if (column := column_for(name, table)) and column.lower() not in lowered
    ]


def render(template: str, columns: list[str], row: list[str], table: Table) -> str:
    """The reason for one flagged record.

    `columns` and `row` are what was read for it, and what that is depends on
    who is asking: a run has the names the rule's SQL selected, and the failed
    records workbook has the attributes the staging table holds. Either
    spelling finds the value, so one template serves both.

    A name neither of them carries cannot be filled in and renders as `?` -
    visible, and not mistaken for a value the customer gave.
    """
    if not template:
        return ""
    values = {name.lower(): value for name, value in zip(columns, row, strict=False)}

    def fill(match: re.Match[str]) -> str:
        name = match.group(1).strip()
        found = _column(name, table)
        wanted = [found.name, found.attribute] if found else [name]
        for candidate in wanted:
            if candidate and candidate.lower() in values:
                return values[candidate.lower()] or BLANK
        return UNKNOWN

    return TOKEN.sub(fill, template)
