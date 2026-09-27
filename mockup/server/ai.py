"""English -> PostgreSQL for validation rules.

Two paths:

* **Claude** (preferred) - the official `anthropic` SDK. The component's real
  schema is handed to the model as DDL, the answer comes back as structured
  JSON, and it is verified against that same schema. If verification finds a
  bad table or a write statement, the errors go back to the model once for a
  repair pass.
* **Local heuristic** - used when the SDK is not installed or no credential is
  available, so the console still demonstrates the flow offline. It reads the
  request for an intent and a column and emits SQL from a template. It is
  clearly labelled as such in the UI; it is not a language model.
"""
from __future__ import annotations

import json
import os
import re

from . import schema as schema_mod

MAX_REPAIR_ATTEMPTS = 2

# Populated after the first real call so we stop retrying a dead credential.
_auth_failed = False
_last_error = None

SYSTEM_PROMPT = """You write PostgreSQL validation queries for Oracle HCM HDL data loads.

A validation rule is a single read-only SELECT. Every row it returns is shown to \
the user as a finding - one record that violates the rule. A rule that returns no \
rows means the data passed.

Requirements:
- Use ONLY the tables and columns in the schema below. Never invent a column name.
- Select line_number from the staging table first, so a finding can be traced back \
to a line in the HDL file, then the columns that explain the finding.
- PostgreSQL dialect: `~` and `!~` for regex, btrim() for whitespace, CURRENT_DATE \
for today, `||` for concatenation.
- A required/mandatory check must treat blanks as missing: \
`col IS NULL OR btrim(col) = ''`.
- To check a value exists in reference data, LEFT JOIN the reference table and \
test for NULL on the joined side.
- One statement. No trailing semicolon. No INSERT, UPDATE, DELETE or DDL.
- Keep it readable: uppercase keywords, one clause per line.

SCHEMA
------
{ddl}"""

OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "sql": {
            "type": "string",
            "description": "The PostgreSQL SELECT statement, formatted across multiple lines.",
        },
        "explanation": {
            "type": "string",
            "description": "One sentence, plain English, describing what the query flags.",
        },
        "tables": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Names of the tables the query reads.",
        },
    },
    "required": ["sql", "explanation", "tables"],
    "additionalProperties": False,
}


# --------------------------------------------------------------------------
# capability reporting (drives the AI Models page)
# --------------------------------------------------------------------------
def _import_sdk():
    try:
        import anthropic  # noqa: F401
        return anthropic
    except ImportError:
        return None


def capability():
    """What the SQL assistant can actually do right now."""
    sdk = _import_sdk()
    has_key = bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))
    if sdk is None:
        note = "The anthropic SDK is not installed - run `pip3 install anthropic` to enable Claude."
    elif _auth_failed:
        note = "Claude rejected the available credential; using the local heuristic."
    elif has_key:
        note = "Claude is configured via an environment credential."
    else:
        note = ("No ANTHROPIC_API_KEY found. An `ant auth login` profile also works; "
                "otherwise the local heuristic is used.")
    return {
        "sdk": sdk is not None,
        "apiKey": has_key,
        "ready": sdk is not None and not _auth_failed,
        "note": note,
        "lastError": _last_error,
    }


# --------------------------------------------------------------------------
# Claude
# --------------------------------------------------------------------------
def _request_kwargs(engine):
    """Per-model thinking and effort settings."""
    model = engine.get("modelId", "claude-opus-5")
    kwargs = {}
    # Haiku is the quick drafter: no adaptive thinking, and `effort` is rejected.
    if not model.startswith("claude-haiku"):
        kwargs["thinking"] = {"type": "adaptive"}
        kwargs["output_config"] = {"effort": engine.get("effort", "medium")}
    return kwargs


def _call_claude(engine, ddl, component, request_text, sql_schema):
    global _auth_failed, _last_error
    import anthropic

    client = anthropic.Anthropic()
    system = SYSTEM_PROMPT.format(ddl=ddl)
    messages = [{
        "role": "user",
        "content": "HDL component: %s\n\nWrite a validation rule for this requirement:\n%s"
                   % (component, request_text),
    }]

    kwargs = _request_kwargs(engine)
    output_config = kwargs.pop("output_config", {})
    output_config["format"] = {"type": "json_schema", "schema": OUTPUT_SCHEMA}

    attempts = []
    for attempt in range(MAX_REPAIR_ATTEMPTS):
        response = client.messages.create(
            model=engine.get("modelId", "claude-opus-5"),
            max_tokens=engine.get("maxTokens", 4000),
            system=system,
            messages=messages,
            output_config=output_config,
            **kwargs
        )
        if response.stop_reason == "refusal":
            raise RuntimeError("Claude declined this request.")

        text = next((b.text for b in response.content if b.type == "text"), "")
        payload = json.loads(text)
        attempts.append(payload)

        verdict = schema_mod.verify(payload.get("sql", ""), sql_schema)
        if verdict["ok"] or attempt == MAX_REPAIR_ATTEMPTS - 1:
            return payload, verdict, attempt + 1

        # Hand the failures back for one repair pass.
        messages = messages + [
            {"role": "assistant", "content": json.dumps(payload)},
            {"role": "user", "content": "That query failed verification:\n- %s\n\n"
                                        "Rewrite it using only the schema above."
                                        % "\n- ".join(verdict["errors"])},
        ]
    return attempts[-1], verdict, MAX_REPAIR_ATTEMPTS


def generate(state, engine, component, module, request_text):
    """Produce SQL for an English requirement. Never raises for a missing key."""
    global _auth_failed, _last_error

    # Built per request and passed down: the server is threaded, so nothing
    # about one request may live in a module global.
    sql_schema = schema_mod.build(state, component, module)
    ddl = schema_mod.render_ddl(sql_schema)

    sdk = _import_sdk()
    if sdk is not None and not _auth_failed:
        try:
            payload, verdict, rounds = _call_claude(
                engine, ddl, component, request_text, sql_schema
            )
            _last_error = None
            return {
                "sql": payload.get("sql", "").strip(),
                "explanation": payload.get("explanation", ""),
                "source": "claude",
                "model": engine.get("modelId"),
                "engine": engine.get("name"),
                "rounds": rounds,
                "verification": verdict,
                "schema": sql_schema,
            }
        except Exception as err:  # degrade rather than break the page
            name = type(err).__name__
            if name in ("AuthenticationError", "PermissionDeniedError"):
                _auth_failed = True
                _last_error = "Claude rejected the credential (%s)." % name
            elif name == "RateLimitError":
                _last_error = "Claude is rate limited; try again shortly."
            elif name in ("APIConnectionError", "APITimeoutError"):
                _last_error = "Could not reach Claude (%s)." % name
            else:
                _last_error = "%s: %s" % (name, err)

    result = heuristic(sql_schema, component, request_text)
    result["verification"] = schema_mod.verify(result["sql"], sql_schema)
    result["schema"] = sql_schema
    result["note"] = _last_error or capability()["note"]
    return result


# --------------------------------------------------------------------------
# local heuristic
# --------------------------------------------------------------------------
def _normalize(text):
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def _match_column(text, table, skip=("line_number", "load_id")):
    """Pick the column the requirement is talking about."""
    norm = _normalize(text)
    squashed = norm.replace(" ", "")
    best, best_score = None, 0
    for column in table["columns"]:
        if column["name"] in skip:
            continue
        words = column["name"].split("_")
        phrase = " ".join(words)
        score = 0
        if phrase in norm:
            score = 10 + len(words)
        else:
            hits = sum(1 for w in words if re.search(r"\b%s\b" % re.escape(w), norm))
            if hits == len(words):
                score = 6 + len(words)
            elif hits:
                score = hits
        if column.get("attribute") and column["attribute"].lower() in squashed:
            score = max(score, 12)
        if score > best_score:
            best, best_score = column, score
    return best if best_score >= 3 else None


def _match_reference(text, sql_schema):
    norm = _normalize(text)
    for table in sql_schema["tables"]:
        if table["kind"] != "reference":
            continue
        label = table["name"].split("_", 1)[-1].replace("_", " ")
        if label in norm:
            return table
    return None


def heuristic(sql_schema, component, request_text):
    """Template-driven SQL. Deliberately simple and clearly labelled."""
    staging = sql_schema["tables"][0]
    norm = _normalize(request_text)
    column = _match_column(request_text, staging)
    name = column["name"] if column else None
    table = staging["name"]
    header = "-- Drafted locally from the request; review before publishing."

    def wrap(body, explanation):
        return {
            "sql": "%s\n%s" % (header, body),
            "explanation": explanation,
            "source": "heuristic",
            "model": None,
            "engine": "Local heuristic",
            "rounds": 1,
        }

    if name:
        is_text = column["type"].startswith("varchar")
        blank = ("%s IS NULL OR btrim(%s) = ''" % (name, name)) if is_text else "%s IS NULL" % name

        if re.search(r"\b(required|mandatory|not null|missing|present|provided|populated|supplied|blank|empty)\b", norm):
            return wrap(
                "SELECT line_number, %s\nFROM %s\nWHERE %s" % (name, table, blank),
                "Flags records where %s is missing or blank." % name,
            )

        if re.search(r"\b(unique|duplicate|duplicated|more than once|twice|no repeats)\b", norm):
            return wrap(
                "SELECT min(line_number) AS line_number, %s, count(*) AS occurrences\n"
                "FROM %s\nGROUP BY %s\nHAVING count(*) > 1" % (name, table, name),
                "Flags values of %s that appear on more than one record." % name,
            )

        if re.search(r"\b(exist|exists|reference|lookup|already|known|valid value|must be in)\b", norm):
            reference = _match_reference(request_text, sql_schema)
            if reference:
                # Join on the like-named column when the reference has one.
                join_column = next(
                    (c["name"] for c in reference["columns"] if c["name"] == name),
                    reference["columns"][0]["name"],
                )
                return wrap(
                    "SELECT s.line_number, s.%s\nFROM %s s\nLEFT JOIN %s r\n  ON r.%s = s.%s\n"
                    "WHERE r.%s IS NULL" % (name, table, reference["name"], join_column, name, join_column),
                    "Flags records whose %s has no match in %s." % (name, reference["name"]),
                )

        if column["type"] == "date":
            if re.search(r"\b(future|after today|later than today|not be after)\b", norm):
                return wrap(
                    "SELECT line_number, %s\nFROM %s\nWHERE %s > CURRENT_DATE" % (name, table, name),
                    "Flags records where %s is in the future." % name,
                )
            if re.search(r"\b(past|before today|earlier than today)\b", norm):
                return wrap(
                    "SELECT line_number, %s\nFROM %s\nWHERE %s < CURRENT_DATE" % (name, table, name),
                    "Flags records where %s is in the past." % name,
                )

        # A pattern may be quoted, or written bare like ^E[0-9]{6}$.
        quoted = re.search(r"[`'\"]([^`'\"]{2,})[`'\"]", request_text or "")
        bare = re.search(r"(\S*(?:\^|\[0-9\]|\\d)\S*)", request_text or "")
        if re.search(r"\b(format|pattern|regex|match|look like|looks like|digits|alphanumeric|uppercase)\b", norm):
            pattern = quoted.group(1) if quoted else (bare.group(1) if bare else "^[A-Z0-9]+$")
            return wrap(
                "SELECT line_number, %s\nFROM %s\nWHERE %s !~ '%s'" % (name, table, name, pattern),
                "Flags records where %s does not match %s." % (name, pattern),
            )

        length = re.search(r"\b(?:longer than|more than|over|max(?:imum)?(?: length)?(?: of)?)\s+(\d+)", norm)
        if length and is_text:
            return wrap(
                "SELECT line_number, %s\nFROM %s\nWHERE length(btrim(%s)) > %s"
                % (name, table, name, length.group(1)),
                "Flags records where %s is longer than %s characters." % (name, length.group(1)),
            )

        return wrap(
            "SELECT line_number, %s\nFROM %s\n-- TODO: express the requirement below as a condition.\n"
            "WHERE %s IS NULL" % (name, table, name),
            "Starting point against %s - the condition still needs writing." % name,
        )

    named = [c["name"] for c in staging["columns"] if c["name"] not in ("line_number", "load_id")]
    columns = ", ".join(named[:4])
    return wrap(
        "SELECT line_number, %s\nFROM %s\n-- TODO: no column matched the request; pick one and\n"
        "-- express the requirement as a WHERE condition." % (columns, table),
        "No column in %s matched the request." % table,
    )
