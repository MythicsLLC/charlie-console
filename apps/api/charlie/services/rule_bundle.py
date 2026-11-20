"""Rules as a file: what one carries out of this console, and into the next.

A rule is a query, what its findings mean, and the values it compares
against. All of that travels as it is. Where it is written for cannot: a
component is id 42 here and id 7 in the next console, and an exported id
would land a rule on whatever happened to be numbered that. So the reach
travels as the names the catalog gives it - the module, the business object
and the component - and is looked up again on the way in. A name this
catalog does not have is a rule that cannot be imported, said at the door
rather than discovered later as a rule reading somebody else's table.

What never travels is standing. An imported rule arrives as a **draft**,
whatever the file says it was: configured means a test passed here, approved
means somebody here reviewed it against this catalog, and neither is a
property of the text. The same goes for the test stamp and the reviewer's
name, which are about runs that happened somewhere else.

Nor does a built-in common rule travel at all. Its SQL is generated per
component from that component's own shape (`services.common_rules`), so
there is nothing of it to carry: the console at the other end builds its own.

The file is JSON, one object, with a `format` marker so a file from a later
console is refused by name instead of half-read. Everything in it is a
rule's own text - no customer rows, no ids, no credentials - which is what
makes a library of checks something a team can keep in Git and hand to the
next project.
"""

import json
from datetime import datetime
from typing import Any

# What the file says it is. Read on the way in: a bundle with no marker, or
# one from a format this console does not know, is refused rather than
# guessed at.
FORMAT = "charlie.rules/1"

# A rule is at most 20_000 characters of SQL, so a library of several hundred
# fits in a couple of megabytes. Larger than this is not a rule bundle.
MAX_BYTES = 4 * 1024 * 1024
MAX_RULES = 500

# How a copy of a name is marked when the library already has the name. Not
# "(copy)", which is what cloning a rule here writes: this one came from
# somewhere else, and that is the thing worth seeing in the list.
MARK = "imported"
MAX_NAME = 200


class Wrong(ValueError):
    """A file that is not a rule bundle, said in the words of whoever has to
    go and find the right one."""


def decode(data: bytes) -> dict[str, Any]:
    """The bundle one upload holds, or a refusal that says what it was.

    Everything checkable without the catalog is checked here: that it is
    JSON, that it is one object, that it says which format it is in, and
    that it holds a list of rules of a sane length. What the rules
    themselves say is the schema's business, and where they point is the
    catalog's.
    """
    if len(data) > MAX_BYTES:
        raise Wrong(f"A rule file is at most {MAX_BYTES // (1024 * 1024)} MB.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as err:
        raise Wrong("That file is not UTF-8 text, so it is not a rule file.") from err
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as err:
        raise Wrong(f"That file is not JSON: {err.msg} (line {err.lineno}).") from err
    if not isinstance(parsed, dict):
        raise Wrong("A rule file holds one JSON object, with the rules under `rules`.")
    said = str(parsed.get("format") or "")
    if not said:
        raise Wrong(f"That file does not say it is a rule file. This console reads {FORMAT}.")
    if said != FORMAT:
        raise Wrong(
            f"That file is in {said} and this console reads {FORMAT}. Export the rules again "
            "from the console they are in."
        )
    rules = parsed.get("rules")
    if not isinstance(rules, list):
        raise Wrong("A rule file holds its rules in a list under `rules`.")
    if not rules:
        raise Wrong("There are no rules in that file.")
    if len(rules) > MAX_RULES:
        raise Wrong(f"That file holds {len(rules)} rules; {MAX_RULES} at a time is the most.")
    return parsed


def free_name(name: str, taken: set[str]) -> str:
    """A name the library does not already have, marked as having come from
    somewhere else.

    Two rules sharing a name is not refused anywhere - the library has
    hundreds and nothing keys on the name - but it is unreadable, and an
    import is exactly where it happens: the same library exported, changed
    and brought back. So the incoming one is marked rather than merged, and
    which is which stays visible in the list.
    """
    stem = name.strip()
    if stem.casefold() not in taken:
        return stem

    def fit(suffix: str) -> str:
        return f"{stem[: MAX_NAME - len(suffix)]}{suffix}"

    tried = fit(f" ({MARK})")
    for n in range(2, 1000):
        if tried.casefold() not in taken:
            return tried
        tried = fit(f" ({MARK} {n})")
    return tried


def filename(count: int, when: datetime) -> str:
    """What the download is called: how many rules, and the day it was taken.

    A day rather than a minute: two exports on one afternoon are the same
    answer to the same question, and a name with seconds in it is a name
    nobody can say out loud.
    """
    return f"charlie-rules-{count}-{when.date().isoformat()}.json"
