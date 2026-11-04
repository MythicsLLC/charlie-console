"""Turn a list of configured conditions into PostgreSQL.

This is the no-SQL path for writing a rule: pick a field, pick an operator, type
a value. Conditions describe what makes a record *wrong*, because every row a
rule returns is reported as a finding.

A field is either a named column - for a rule written against one component - or
an attribute *class* such as "any required attribute", for a common rule that
has to work against any component. A class expands, at the moment the rule is
used, to whichever of that component's columns belong to it, OR'd together:
"any required attribute is empty" means the record is flagged if any one of them
is.

Building the SQL here rather than in the browser keeps quoting, type handling
and operator semantics in one place.
"""
from __future__ import annotations

import re

from .schema import sql_name


class ConditionError(ValueError):
    """Raised when a condition cannot be turned into SQL."""


# arity: how many values the operator takes. "list" means a comma-separated set.
OPERATORS = {
    "eq":            {"label": "is",                   "arity": 1,      "types": ["text", "number", "date"]},
    "ne":            {"label": "is not",               "arity": 1,      "types": ["text", "number", "date"]},
    "lt":            {"label": "is less than",         "arity": 1,      "types": ["number", "date"]},
    "lte":           {"label": "is at most",           "arity": 1,      "types": ["number", "date"]},
    "gt":            {"label": "is greater than",      "arity": 1,      "types": ["number", "date"]},
    "gte":           {"label": "is at least",          "arity": 1,      "types": ["number", "date"]},
    "between":       {"label": "is between",           "arity": 2,      "types": ["number", "date"]},
    "not_between":   {"label": "is not between",       "arity": 2,      "types": ["number", "date"]},
    "in":            {"label": "is one of",            "arity": "list", "types": ["text", "number"]},
    "not_in":        {"label": "is not one of",        "arity": "list", "types": ["text", "number"]},
    "contains":      {"label": "contains",             "arity": 1,      "types": ["text"]},
    "not_contains":  {"label": "does not contain",     "arity": 1,      "types": ["text"]},
    "starts_with":   {"label": "starts with",          "arity": 1,      "types": ["text"]},
    "ends_with":     {"label": "ends with",            "arity": 1,      "types": ["text"]},
    "matches":       {"label": "matches pattern",      "arity": 1,      "types": ["text"]},
    "not_matches":   {"label": "does not match",       "arity": 1,      "types": ["text"]},
    "empty":         {"label": "is empty",             "arity": 0,      "types": ["text", "number", "date"]},
    "not_empty":     {"label": "is not empty",         "arity": 0,      "types": ["text", "number", "date"]},
    "future":        {"label": "is in the future",     "arity": 0,      "types": ["date"]},
    "past":          {"label": "is in the past",       "arity": 0,      "types": ["date"]},
    "longer_than":   {"label": "is longer than",       "arity": 1,      "types": ["text"]},
    "padded":        {"label": "has leading or trailing spaces", "arity": 0, "types": ["text"]},
}

# An attribute class stands in for "whichever of this component's columns are
# like this". Mixed classes hold columns of several types, so only type-agnostic
# operators are offered for them.
CLASSES = {
    "any":      {"label": "any attribute",          "kind": "mixed", "test": lambda c: True},
    "required": {"label": "any required attribute", "kind": "mixed", "test": lambda c: c.get("required")},
    "key":      {"label": "any key attribute",      "kind": "mixed", "test": lambda c: c.get("key")},
    "text":     {"label": "any text attribute",     "kind": "text",  "test": lambda c: column_kind(c) == "text"},
    "date":     {"label": "any date attribute",     "kind": "date",  "test": lambda c: column_kind(c) == "date"},
    "number":   {"label": "any number attribute",   "kind": "number","test": lambda c: column_kind(c) == "number"},
}

MIXED_OPERATORS = ["empty", "not_empty"]

JOINS = {"and": "AND", "or": "OR"}


def column_kind(column):
    if column["type"] == "date":
        return "date"
    if column["type"].startswith("numeric") or column["type"] == "integer":
        return "number"
    return "text"


def operators_for(kind):
    return [
        {"id": op, "label": spec["label"], "arity": spec["arity"]}
        for op, spec in OPERATORS.items()
        if kind in spec["types"]
    ]


def attribute_columns(schema):
    return [c for c in schema["tables"][0]["columns"] if c.get("attribute")]


def columns_in_class(schema, class_id):
    spec = CLASSES.get(class_id)
    if not spec:
        return []
    return [c for c in attribute_columns(schema) if spec["test"](c)]


def operators_for_class(class_id):
    spec = CLASSES[class_id]
    if spec["kind"] == "mixed":
        return [{"id": op, "label": OPERATORS[op]["label"], "arity": OPERATORS[op]["arity"]}
                for op in MIXED_OPERATORS]
    return operators_for(spec["kind"])


def describe(schema, scope="component"):
    """What the builder can offer.

    For a rule bound to one component that is its real columns; for a common
    rule it is the attribute classes, which resolve per component later.
    """
    staging = schema["tables"][0]
    if scope == "common":
        fields = [
            {"name": "class:%s" % key, "attribute": spec["label"], "kind": spec["kind"],
             "operators": operators_for_class(key)}
            for key, spec in CLASSES.items()
        ]
        return {"table": None, "scope": "common", "columns": fields}

    columns = []
    for column in attribute_columns(schema):
        kind = column_kind(column)
        columns.append({
            "name": column["name"],
            "attribute": column["attribute"],
            "kind": kind,
            "operators": operators_for(kind),
        })
    return {"table": staging["name"], "scope": "component", "columns": columns}


# --------------------------------------------------------------------------
def _quote(text):
    return "'%s'" % str(text).replace("'", "''")


def _literal(kind, raw):
    text = str(raw).strip()
    if text == "":
        raise ConditionError("A value is required.")
    if kind == "number":
        if not re.match(r"^-?\d+(\.\d+)?$", text):
            raise ConditionError("%s is not a number." % text)
        return text
    if kind == "date":
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", text):
            raise ConditionError("%s is not a date (use YYYY-MM-DD)." % text)
        return "DATE %s" % _quote(text)
    return _quote(text)


def _values(condition):
    raw = condition.get("values")
    if raw is None:
        raw = [condition.get("value", "")]
    if isinstance(raw, str):
        raw = [raw]
    return list(raw)


def _fragment(column, condition):
    op = condition.get("operator")
    spec = OPERATORS.get(op)
    if not spec:
        raise ConditionError("Unknown operator '%s'." % op)
    kind = column_kind(column)
    if kind not in spec["types"]:
        raise ConditionError("'%s' cannot be used on %s." % (spec["label"], column["name"]))

    name = sql_name(column["name"])
    values = _values(condition)

    if spec["arity"] == 0:
        if op == "empty":
            return "(%s IS NULL OR btrim(%s::text) = '')" % (name, name)
        if op == "not_empty":
            return "(%s IS NOT NULL AND btrim(%s::text) <> '')" % (name, name)
        if op == "future":
            return "%s > CURRENT_DATE" % name
        if op == "past":
            return "%s < CURRENT_DATE" % name
        if op == "padded":
            return "%s <> btrim(%s)" % (name, name)

    if spec["arity"] == "list":
        items = [v for v in (values[0].split(",") if len(values) == 1 else values) if str(v).strip()]
        if not items:
            raise ConditionError("List a value or two for '%s'." % spec["label"])
        rendered = ", ".join(_literal(kind, v) for v in items)
        return "%s %sIN (%s)" % (name, "NOT " if op == "not_in" else "", rendered)

    if spec["arity"] == 2:
        if len(values) < 2:
            raise ConditionError("'%s' needs two values." % spec["label"])
        low, high = _literal(kind, values[0]), _literal(kind, values[1])
        return "%s %sBETWEEN %s AND %s" % (name, "NOT " if op == "not_between" else "", low, high)

    value = values[0] if values else ""
    if op in ("contains", "not_contains", "starts_with", "ends_with"):
        text = str(value).strip()
        if text == "":
            raise ConditionError("A value is required.")
        pattern = {"contains": "%%%s%%", "not_contains": "%%%s%%",
                   "starts_with": "%s%%", "ends_with": "%%%s"}[op] % text.replace("'", "''")
        return "%s %sILIKE '%s'" % (name, "NOT " if op == "not_contains" else "", pattern)
    if op in ("matches", "not_matches"):
        return "%s %s %s" % (name, "!~" if op == "not_matches" else "~", _literal("text", value))
    if op == "longer_than":
        return "length(btrim(%s)) > %s" % (name, _literal("number", value))

    symbol = {"eq": "=", "ne": "<>", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}[op]
    return "%s %s %s" % (name, symbol, _literal(kind, value))


def build(schema, join, conditions):
    """SQL selecting the records these conditions flag."""
    if not conditions:
        raise ConditionError("Add at least one condition.")
    joiner = JOINS.get((join or "and").lower())
    if not joiner:
        raise ConditionError("Conditions are joined with AND or OR.")

    staging = schema["tables"][0]
    by_name = {c["name"]: c for c in staging["columns"]}

    fragments = []
    used = []
    for condition in conditions:
        field = condition.get("field") or condition.get("column")
        if isinstance(field, str) and field.startswith("class:"):
            class_id = field.split(":", 1)[1]
            if class_id not in CLASSES:
                raise ConditionError("'%s' is not an attribute class." % field)
            columns = columns_in_class(schema, class_id)
            if not columns:
                raise ConditionError("%s has no %s."
                                     % (staging["name"], CLASSES[class_id]["label"][4:]))
            parts = [_fragment(c, condition) for c in columns]
            fragments.append("(%s)" % "\n       OR ".join(parts) if len(parts) > 1 else parts[0])
            for c in columns:
                if c["name"] not in used:
                    used.append(c["name"])
            continue

        column = by_name.get(field)
        if not column:
            raise ConditionError("'%s' is not a column of %s." % (field, staging["name"]))
        fragments.append(_fragment(column, condition))
        if column["name"] not in used:
            used.append(column["name"])

    selected = ", ".join(["line_number"] + [sql_name(name) for name in used])
    separator = "\n   %s " % joiner
    return "SELECT %s\nFROM %s\nWHERE %s" % (
        selected, sql_name(staging["name"]), separator.join(fragments)
    )
