"""A rule's bind variables: the values it compares against, named in its SQL.

A rule that checks `"ActionCode" = 'HIRE'` has one customer's word for hire
written into its logic, and the next customer calls it something else. The
only way to run the same check there was to copy the rule and edit the SQL,
which is two rules to approve, two to keep and one to forget. So the value
comes out of the query and gets a name:

    SELECT line_number FROM {component}
    WHERE "ActionCode" NOT IN ({HireCodes})

`{HireCodes}` is a bind variable. It is declared on the rule, with a
description saying what it is for and a value saying what it is, and it is
filled in - as a SQL literal, never as SQL - every time the query is parsed,
checked, formatted or run. What the rule *does* is the SQL; what it compares
against is a parameter of it, and changing one is not changing the other.

A bind is written in braces, the way `{component}` already is
(`charlie.services.sql_check`), and matched the same way: without case, and
with spaces inside the braces allowed. `{component}` itself is reserved -
that wildcard is a table name, not a value - and a brace naming nothing stays
exactly as written, so the SQL checker reports it rather than this quietly
swallowing it.

**A value is a value.** It becomes a quoted literal, a number, or a
comma-separated list of quoted literals, and nothing else: no fragment of a
caller's text ever reaches the query as SQL. That is what lets the value be
changed, or a test be run with somebody else's words, without the rule going
back to draft - the logic that was approved is untouched, and the sandbox
still sees one read-only SELECT over the tables the rule was verified
against.

A variable is declared and configured on the rule, in the library, and
nowhere else. Every workspace the rule runs in reads the same value: the
check and what it compares against were reviewed together, and a workspace
quietly running it against other codes would be running something nobody
approved. `with_values` exists for the one case that is not a change to the
rule at all - a single test of it, which is forgotten when it ends.
"""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from charlie.services import sql_check

# What a bind may be called, and how many a rule may have. The cap is there
# because a rule with two dozen parameters is a report, not a check.
NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}$")
MAX_BINDS = 20
MAX_VALUE = 2_000
MAX_DESCRIPTION = 400
# The wildcard stands for a table, so it cannot also stand for a value.
RESERVED = frozenset({sql_check.WILDCARD_NAME.lower()})

# A bind in the SQL. Deliberately the same shape as the wildcard, and read
# without case for the same reason: the author types the name they declared,
# not the spelling a parser would insist on.
PLACEHOLDER = re.compile(r"\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}")

# What a value is read as, and so what it becomes in the query.
TEXT = "text"
NUMBER = "number"
LIST = "list"
KINDS = (TEXT, NUMBER, LIST)

# What a figure may look like. `Decimal` also accepts `NaN`, `Infinity` and
# underscore separators; a rule's parameter is a figure somebody typed.
FIGURE = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$", re.I)


class Wrong(ValueError):
    """A bind, or a value for one, that cannot be used. The message is for
    whoever sent it."""


@dataclass(frozen=True)
class Bind:
    """One bind variable as the rule holds it: what it is called, what it is
    for, how its value is read, and the value itself."""

    name: str
    description: str = ""
    kind: str = TEXT
    value: str = ""

    @property
    def key(self) -> str:
        """What it is matched by: the name without case."""
        return self.name.lower()


def _quoted(value: str) -> str:
    """One text value as PostgreSQL spells it. The doubling is the whole of
    why a value can never be SQL."""
    return "'" + value.replace("'", "''") + "'"


def items(value: str) -> list[str]:
    """A list value's items. Commas or newlines separate them, blanks are
    dropped, and the order typed is kept."""
    return [item.strip() for item in re.split(r"[,\n]", value or "") if item.strip()]


def number(value: str) -> str:
    """A number value as it goes into the query, or a refusal."""
    text = (value or "").strip()
    if not FIGURE.match(text):
        raise Wrong(f"{text or 'An empty value'} is not a number.")
    try:
        Decimal(text)
    except (InvalidOperation, ValueError) as err:
        raise Wrong(f"{text} is not a number.") from err
    return text


def literal(kind: str, value: str) -> str:
    """One bind's value as it appears in the SQL.

    Text is quoted, a number goes in bare, and a list becomes the quoted
    items a rule can write `IN ({Codes})` around. An empty list is `NULL`,
    which is valid SQL that matches nothing - the honest reading of "this
    customer has none of those".
    """
    if kind == NUMBER:
        return number(value)
    if kind == LIST:
        found = items(value)
        return ", ".join(_quoted(item) for item in found) if found else "NULL"
    return _quoted(value or "")


def unreadable(kind: str, value: str) -> str:
    """Why this kind cannot read this value, in the words whoever sent it
    needs, or "" when it can.

    The one question asked wherever a value arrives - declared on a rule, or
    typed for a single test of one - and asked by filling it in, so what is
    refused here is exactly what `literal` could not do.
    """
    try:
        literal(kind, value)
    except Wrong as err:
        return str(err)
    return ""


def expand(sql: str, binds: Sequence[Bind]) -> str:
    """The SQL as it is parsed and as it runs: every bind filled in.

    A brace this rule has no bind for is left exactly as written. That is
    what keeps a typo honest: `{HireCode}` where the bind is `{HireCodes}`
    reaches the SQL checker as the unparseable text it is, and is refused
    there with the line and column, rather than disappearing into an empty
    string here.
    """
    by_key = {b.key: b for b in binds}

    def fill(match: re.Match[str]) -> str:
        found = by_key.get(match.group(1).lower())
        return match.group(0) if found is None else literal(found.kind, found.value)

    return PLACEHOLDER.sub(fill, sql or "")


def quoted(sql: str) -> list[str]:
    """The placeholders this SQL writes inside quotes, in the order written.

    A brace is filled in with something already written as SQL - a bind
    variable as a quoted value, `{component}` as the table's quoted name - so
    quoting it again produces `''HIRE''`, which is a parse error somewhere
    to the right of where the author was looking. It is always a mistake, and
    it is one the parser cannot describe, so it is caught by name before the
    parser is asked.

    Both kinds of quote: `'{Codes}'` is text and `"{component}"` an
    identifier, and the brace means nothing inside either. A doubled quote is
    an escaped one, exactly as PostgreSQL reads it, so `'it''s {Codes}'`
    is one piece of text with a brace in it and is reported.
    """
    text = sql or ""
    spans: list[tuple[int, int]] = []
    i, start, mark = 0, -1, ""
    while i < len(text):
        char = text[i]
        if not mark:
            if char in "'\"":
                mark, start = char, i
        elif char == mark:
            # Doubled: an escaped quote, so the run of text carries on.
            if i + 1 < len(text) and text[i + 1] == mark:
                i += 1
            else:
                spans.append((start, i))
                mark = ""
        i += 1
    if mark:
        # Unclosed: the parser will say so. Everything after it reads as
        # inside the quotes, which is what makes a brace there meaningless.
        spans.append((start, len(text)))
    return [
        match.group(1)
        for match in PLACEHOLDER.finditer(text)
        if any(begin < match.start() and match.end() <= end for begin, end in spans)
    ]


# What a bind becomes while the query is laid out: an identifier sqlglot
# carries through untouched, in a spelling no column of ours could collide
# with. A bind stands where a value stands, and an identifier parses there.
STANDIN = "charlie_bind_"


def stand_in(sql: str, binds: Sequence[Bind]) -> tuple[str, dict[str, str]]:
    """The SQL with each bind swapped for something that parses, and the map
    that puts the braces back.

    Formatting prints the query from its parse tree, and braces are not SQL -
    so laying out a rule with binds in it means standing something in for
    them and restoring it, exactly as the wildcard is handled. The rule is
    stored as it was written, braces and all.
    """
    marks: dict[str, str] = {}
    held = {b.key for b in binds}

    def mark(match: re.Match[str]) -> str:
        key = match.group(1).lower()
        if key in RESERVED or key not in held:
            return match.group(0)
        marks[f"{STANDIN}{key}"] = f"{{{match.group(1)}}}"
        return f"{STANDIN}{key}"

    return PLACEHOLDER.sub(mark, sql or ""), marks


def put_back(sql: str, marks: Mapping[str, str]) -> str:
    """The laid-out query with its braces again."""
    for mark, written in marks.items():
        sql = re.sub(rf"\b{re.escape(mark)}\b", written, sql, flags=re.I)
    return sql


def clean(rows: Iterable[Mapping[str, object]]) -> list[Bind]:
    """The binds a request sent, checked and tidied, or a refusal.

    Checked here rather than at each endpoint because the answer is the same
    wherever they arrive from: a name SQL can hold, a name nothing else has
    taken, a kind this knows how to fill in, and a value that kind can
    actually be read as.
    """
    found: list[Bind] = []
    seen: set[str] = set()
    for row in rows:
        name = str(row.get("name") or "").strip()
        if not NAME.match(name):
            raise Wrong(
                f"{name or 'A bind variable'} is not a usable name: start with a letter and "
                "use letters, digits and underscores, up to 40 characters."
            )
        if name.lower() in RESERVED:
            raise Wrong(f"{{{name}}} is the table the rule runs against, so it cannot be a value.")
        if name.lower() in seen:
            raise Wrong(f"There are two bind variables called {name}.")
        seen.add(name.lower())
        kind = str(row.get("kind") or TEXT).strip().lower()
        if kind not in KINDS:
            raise Wrong(f"{name} has to be text, a number or a list.")
        value = str(row.get("value") or "")
        description = str(row.get("description") or "").strip()
        if len(value) > MAX_VALUE:
            raise Wrong(f"{name}'s value is longer than {MAX_VALUE} characters.")
        if len(description) > MAX_DESCRIPTION:
            raise Wrong(f"{name}'s description is longer than {MAX_DESCRIPTION} characters.")
        if wrong := unreadable(kind, value):
            raise Wrong(f"{name}: {wrong}")
        found.append(Bind(name, description, kind, value))
    if len(found) > MAX_BINDS:
        raise Wrong(f"A rule may have at most {MAX_BINDS} bind variables.")
    return found


def of(stored: object) -> list[Bind]:
    """The binds as a rule holds them, from the JSON column.

    Anything that is not a bind is left out rather than raised over: what is
    stored was checked by `clean` on the way in, and a validation run is no
    place to discover otherwise.
    """
    if not isinstance(stored, list):
        return []
    out: list[Bind] = []
    for row in stored:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or "").strip()
        kind = str(row.get("kind") or TEXT).strip().lower()
        if not NAME.match(name) or kind not in KINDS:
            continue
        out.append(Bind(name, str(row.get("description") or ""), kind, str(row.get("value") or "")))
    return out


def dumped(binds: Sequence[Bind]) -> list[dict[str, str]]:
    """The binds as the column holds them, and as the browser reads them."""
    return [
        {"name": b.name, "description": b.description, "kind": b.kind, "value": b.value}
        for b in binds
    ]


def with_values(binds: Sequence[Bind], values: Mapping[str, str] | None) -> list[Bind]:
    """The same binds, with the values one test of the rule asks for.

    Nothing is stored: this is "try the same check with these words", which
    is a question about the rule rather than a change to it. A test may not
    invent a parameter the rule does not have, or hand a number bind
    something that is not one; both are refused by name, because a value
    silently ignored is a test that reports on the wrong codes.
    """
    if not values:
        return list(binds)
    by_key = {b.key: b for b in binds}
    unknown = sorted(name for name in values if name.lower() not in by_key)
    if unknown:
        held = ", ".join(b.name for b in binds) or "none"
        raise Wrong(f"This rule has no bind variable called {', '.join(unknown)}. It has: {held}.")
    sent = {name.lower(): text for name, text in values.items()}
    out: list[Bind] = []
    for bind in binds:
        if bind.key not in sent:
            out.append(bind)
            continue
        value = str(sent[bind.key] or "")
        if len(value) > MAX_VALUE:
            raise Wrong(f"{bind.name}'s value is longer than {MAX_VALUE} characters.")
        if wrong := unreadable(bind.kind, value):
            raise Wrong(f"{bind.name}: {wrong}")
        out.append(Bind(bind.name, bind.description, bind.kind, value))
    return out
