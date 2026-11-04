"""The SQL schema a validation rule is written against.

Every HDL component becomes a staging table whose columns come from that
component's attribute metadata, so the schema handed to the model is derived
from the same source the UI shows - it cannot drift. Reference tables stand in
for live HCM data a rule may join against.

This module also verifies SQL after the fact: a rule is a read-only SELECT over
known tables, and anything else is rejected before it can be saved.
"""
from __future__ import annotations

import re

# Standard columns every HDL staging table carries, on top of its attributes.
LOAD_COLUMNS = [
    {"name": "line_number", "type": "integer", "note": "1-based line in the HDL file"},
    {"name": "load_id", "type": "varchar(40)", "note": "identifies one upload"},
]

TYPE_MAP = {
    "VARCHAR": "varchar(240)",
    "DATE": "date",
    "NUMBER": "numeric(18,2)",
}

WRITE_KEYWORDS = [
    "insert", "update", "delete", "drop", "alter", "truncate", "create",
    "grant", "revoke", "copy", "merge", "vacuum", "call", "do",
]

# Words that show up in SQL but are never column references.
SQL_WORDS = set("""
select from where join left right inner outer full cross on as and or not null is
in exists between like ilike similar to group by having order limit offset union
all distinct case when then else end asc desc with recursive using natural
count sum avg min max coalesce nullif cast extract substring trim upper lower
length char_length position overlay both leading trailing date interval current_date
current_timestamp now true false any some array unnest lateral filter over partition
row_number rank dense_rank lag lead first_value last_value regexp_replace concat
""".split())


def snake(label):
    """PersonName -> person_name, 'National Identifier' -> national_identifier."""
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def identifier(name):
    """The identifier a component or attribute takes: its own name, as HDL
    spells it. Only what cannot stand in an identifier is changed."""
    base = re.sub(r"[^A-Za-z0-9_]+", "_", (name or "").strip()).strip("_") or "column"
    return "_" + base if base[0].isdigit() else base


def sql_name(name):
    """The identifier as a rule has to write it. `PersonNumber` is not
    `personnumber` to PostgreSQL, so anything but a plain lower-case name
    is written quoted."""
    return name if re.match(r"^[a-z_][a-z0-9_]*$", name or "") else '"%s"' % name


def staging_table_name(component):
    return identifier(component)


def staging_table(state, component):
    """Build the staging table definition for one HDL component."""
    attributes = state["attributes"].get(component) or state["attributes"]["_default"]
    columns = [dict(col) for col in LOAD_COLUMNS]
    for attr in attributes:
        notes = []
        if attr.get("key"):
            notes.append("user key")
        if attr.get("required"):
            notes.append("required by HDL")
        if not attr.get("included", True):
            notes.append("excluded from this load")
        columns.append({
            "name": identifier(attr["name"]),
            "type": TYPE_MAP.get(attr["type"], "varchar(240)"),
            "note": ", ".join(notes),
            "attribute": attr["name"],
            "required": bool(attr.get("required")),
            "key": bool(attr.get("key")),
            "included": bool(attr.get("included", True)),
        })
    return {
        "name": staging_table_name(component),
        "kind": "staging",
        "description": "Rows parsed from the HDL file for %s. One row per record." % component,
        "columns": columns,
    }


def reference_tables(state, module):
    """Reference tables available to a rule in this module."""
    out = []
    for table in state.get("referenceTables", []):
        modules = table.get("modules", ["*"])
        if "*" in modules or module in modules:
            copy = dict(table)
            copy["kind"] = "reference"
            out.append(copy)
    return out


def build(state, component, module):
    """The full schema a rule for this component may reference."""
    tables = [staging_table(state, component)] + reference_tables(state, module)
    return {
        "component": component,
        "module": module,
        "stagingTable": staging_table_name(component),
        "tables": tables,
    }


def render_ddl(schema):
    """The schema as CREATE TABLE text - this is what the model reads."""
    lines = []
    for table in schema["tables"]:
        lines.append("-- %s" % table["description"])
        lines.append("CREATE TABLE %s (" % sql_name(table["name"]))
        # Quoted as a rule has to write them, so SQL copied out of this DDL
        # reads the columns that are there.
        written = {c["name"]: sql_name(c["name"]) for c in table["columns"]}
        name_width = max(len(n) for n in written.values())
        type_width = max(len(c["type"]) for c in table["columns"])
        last = len(table["columns"]) - 1
        for index, column in enumerate(table["columns"]):
            # The comma belongs to the column, not to the trailing comment.
            decl = "    %-*s %s%s" % (
                name_width, written[column["name"]], column["type"],
                "" if index == last else ",",
            )
            if column.get("note"):
                pad = name_width + type_width + 6
                decl = "%-*s -- %s" % (pad, decl, column["note"])
            lines.append(decl)
        lines.append(");")
        lines.append("")
    return "\n".join(lines).strip()


# --------------------------------------------------------------------------
# verification
# --------------------------------------------------------------------------
def _strip_noise(sql):
    """Remove comments and string literals so identifier scanning is honest."""
    sql = re.sub(r"--[^\n]*", " ", sql)
    sql = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    sql = re.sub(r"'(?:[^']|'')*'", " '?' ", sql)  # no letters, so it can't look like a column
    # A cast names a type, not a column: btrim(x::text) reads only x.
    sql = re.sub(r"::\s*[a-zA-Z_][a-zA-Z0-9_]*(\s*\[\s*\])?", " ", sql)
    sql = re.sub(r'"([^"]*)"', r"\1", sql)
    return sql


def verify(sql, schema):
    """Check a rule's SQL against the schema.

    Unknown tables and anything that writes are errors - they block saving.
    Unknown columns are warnings: regex cannot tell a column from an alias or a
    function result, so it reports rather than blocks.
    """
    errors = []
    warnings = []
    body = _strip_noise(sql or "")
    lowered = body.lower()

    if not body.strip():
        return {"ok": False, "errors": ["The rule has no SQL."], "warnings": [], "tables": []}

    statements = [s for s in body.split(";") if s.strip()]
    if len(statements) > 1:
        errors.append("A rule must be a single statement; found %d." % len(statements))

    for keyword in WRITE_KEYWORDS:
        if re.search(r"\b%s\b" % keyword, lowered):
            errors.append("A rule must be read-only, but this SQL uses %s." % keyword.upper())

    if not re.match(r"^\s*(with|select)\b", lowered):
        errors.append("A rule must start with SELECT (or WITH ... SELECT).")

    # Keyed without case, because the scan below reads lowered SQL and an
    # unquoted name is lower case to PostgreSQL as well.
    known_tables = {t["name"].lower(): t for t in schema["tables"]}
    offered = ", ".join(sorted(sql_name(t["name"]) for t in schema["tables"]))
    referenced = []
    aliases = {}
    for match in re.finditer(r"\b(?:from|join)\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(?:as\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?", lowered):
        table, alias = match.group(1), match.group(2)
        if table in SQL_WORDS:
            continue
        referenced.append(table)
        if table in known_tables:
            aliases[table] = table
            if alias and alias not in SQL_WORDS:
                aliases[alias] = table
        elif table not in known_tables:
            errors.append(
                "Table '%s' does not exist. Available: %s." % (table, offered)
            )

    if not referenced:
        warnings.append("The SQL does not read from any table.")
    elif schema["stagingTable"].lower() not in referenced:
        warnings.append(
            "The SQL never reads %s, so it cannot report findings against the loaded records."
            % schema["stagingTable"]
        )

    # Qualified references (alias.column) can be checked precisely.
    for match in re.finditer(r"\b([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\b", lowered):
        prefix, column = match.group(1), match.group(2)
        table = aliases.get(prefix)
        if not table:
            continue
        columns = {c["name"].lower(): c["name"] for c in known_tables[table]["columns"]}
        if column != "*" and column not in columns:
            warnings.append(
                "%s.%s is not a column of %s. Columns: %s."
                % (prefix, column, table, ", ".join(sorted(columns.values())))
            )

    # With a single table in play, a bare identifier is unambiguous enough
    # to check. With joins it could belong to either side, so leave it alone.
    distinct = set(referenced)
    if len(distinct) == 1 and not errors:
        only = distinct.pop()
        if only in known_tables:
            columns = {c["name"].lower(): c["name"] for c in known_tables[only]["columns"]}
            seen = set()
            # Output aliases (`count(*) AS occurrences`) are names the query
            # creates, not columns it reads.
            declared = set(re.findall(r"\bas\s+([a-z_][a-z0-9_]*)", lowered))
            scrubbed = re.sub(r"\b[a-zA-Z_][a-zA-Z0-9_]*\.", " ", lowered)
            for match in re.finditer(r"\b([a-z_][a-z0-9_]*)\b(\s*\()?", scrubbed):
                word, is_call = match.group(1), match.group(2)
                if is_call or word in SQL_WORDS or word in known_tables or word in columns:
                    continue
                if word in aliases or word in declared:
                    continue
                if word in seen:
                    continue
                seen.add(word)
                warnings.append(
                    "'%s' is not a column of %s. Columns: %s."
                    % (word, only, ", ".join(sorted(columns.values())))
                )

    return {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "tables": sorted(set(referenced)),
    }
