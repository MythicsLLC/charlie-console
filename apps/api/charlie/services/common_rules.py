"""SQL for the built-in common rules.

A component rule names its columns, so it only fits the component it was
written for. A common rule is written against the *shape* of a staging table
("every required attribute is filled in"), so its SQL is generated from the
component's own schema each time it runs, and always names real columns.
"""

from collections.abc import Callable

from charlie.services.rule_schema import Column, Table


def _attributes(table: Table) -> list[Column]:
    return [c for c in table.columns if c.attribute]


def _is_text(column: Column) -> bool:
    return column.type.startswith("varchar")


def _blank(column: Column) -> str:
    if _is_text(column):
        return f"{column.name} IS NULL OR btrim({column.name}) = ''"
    return f"{column.name} IS NULL"


def _required_populated(table: Table) -> str | None:
    columns = [c for c in _attributes(table) if c.required]
    if not columns:
        return None
    tests = "\n   OR ".join(_blank(c) for c in columns)
    names = ", ".join(c.name for c in columns)
    return f"SELECT line_number, {names}\nFROM {table.name}\nWHERE {tests}"


def _keys_unique(table: Table) -> str | None:
    keys = ", ".join(c.name for c in _attributes(table) if c.key)
    if not keys:
        return None
    return (
        f"SELECT min(line_number) AS line_number, {keys}, count(*) AS occurrences\n"
        f"FROM {table.name}\nGROUP BY {keys}\nHAVING count(*) > 1"
    )


def _no_surrounding_whitespace(table: Table) -> str | None:
    columns = [c.name for c in _attributes(table) if _is_text(c)]
    if not columns:
        return None
    tests = "\n   OR ".join(f"{c} <> btrim({c})" for c in columns)
    return f"SELECT line_number\nFROM {table.name}\nWHERE {tests}"


def _dates_not_future(table: Table) -> str | None:
    columns = [c.name for c in _attributes(table) if c.type == "date"]
    if not columns:
        return None
    tests = "\n   OR ".join(f"{c} > CURRENT_DATE" for c in columns)
    return f"SELECT line_number, {', '.join(columns)}\nFROM {table.name}\nWHERE {tests}"


GENERATORS: dict[str, Callable[[Table], str | None]] = {
    "required_populated": _required_populated,
    "keys_unique": _keys_unique,
    "no_surrounding_whitespace": _no_surrounding_whitespace,
    "dates_not_future": _dates_not_future,
}


def sql_for(kind: str, staging: Table) -> str | None:
    """The rule's SQL for this component, or None when it has nothing to check."""
    generator = GENERATORS.get(kind)
    return generator(staging) if generator else None
