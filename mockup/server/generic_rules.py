"""Rules that work against any HDL component.

A component rule names its columns, so it only fits the component it was written
for. A generic rule is written against the *shape* of a staging table instead -
"everything marked required must be filled in" - so it can be added to any
component. The SQL is generated from that component's own attribute metadata at
the moment it is used, which is why it always names real columns.
"""
from __future__ import annotations

from .schema import sql_name


def _attribute_columns(schema):
    """Real attribute columns, skipping the load bookkeeping ones."""
    return [c for c in schema["tables"][0]["columns"] if c.get("attribute")]


def _is_text(column):
    return column["type"].startswith("varchar")


def _blank_test(column):
    name = sql_name(column["name"])
    if _is_text(column):
        return "%s IS NULL OR btrim(%s) = ''" % (name, name)
    return "%s IS NULL" % name


# -- generators -------------------------------------------------------------
def _required_populated(schema, table):
    columns = [c for c in _attribute_columns(schema) if c["required"]]
    if not columns:
        return None
    tests = "\n   OR ".join(_blank_test(c) for c in columns)
    names = ", ".join(sql_name(c["name"]) for c in columns)
    return "SELECT line_number, %s\nFROM %s\nWHERE %s" % (names, table, tests)


def _keys_unique(schema, table):
    keys = [sql_name(c["name"]) for c in _attribute_columns(schema) if c["key"]]
    if not keys:
        return None
    joined = ", ".join(keys)
    return (
        "SELECT min(line_number) AS line_number, %s, count(*) AS occurrences\n"
        "FROM %s\nGROUP BY %s\nHAVING count(*) > 1" % (joined, table, joined)
    )


def _no_surrounding_whitespace(schema, table):
    columns = [sql_name(c["name"]) for c in _attribute_columns(schema) if _is_text(c)]
    if not columns:
        return None
    tests = "\n   OR ".join("%s <> btrim(%s)" % (c, c) for c in columns)
    return "SELECT line_number\nFROM %s\nWHERE %s" % (table, tests)


def _dates_not_future(schema, table):
    columns = [sql_name(c["name"]) for c in _attribute_columns(schema) if c["type"] == "date"]
    if not columns:
        return None
    tests = "\n   OR ".join("%s > CURRENT_DATE" % c for c in columns)
    names = ", ".join(columns)
    return "SELECT line_number, %s\nFROM %s\nWHERE %s" % (names, table, tests)


GENERATORS = {
    "required_populated": {
        "name": "Required attributes must be filled in",
        "description": "Flags records where an attribute marked required is missing or blank.",
        "needs": "at least one required attribute",
        "build": _required_populated,
    },
    "keys_unique": {
        "name": "Key attributes must be unique",
        "description": "Flags records that repeat a combination of key attributes.",
        "needs": "at least one key attribute",
        "build": _keys_unique,
    },
    "no_surrounding_whitespace": {
        "name": "No leading or trailing spaces",
        "description": "Flags text values padded with whitespace, a common cause of failed matches.",
        "needs": "at least one text attribute",
        "build": _no_surrounding_whitespace,
    },
    "dates_not_future": {
        "name": "Dates must not be in the future",
        "description": "Flags records carrying a date later than today.",
        "needs": "at least one date attribute",
        "build": _dates_not_future,
    },
}


def exists(kind):
    return kind in GENERATORS


def build(schema, kind):
    """SQL for this component, or None when the component cannot support it."""
    generator = GENERATORS.get(kind)
    if not generator:
        return None
    return generator["build"](schema, sql_name(schema["stagingTable"]))


def requirement(kind):
    generator = GENERATORS.get(kind)
    return generator["needs"] if generator else "a compatible attribute"
