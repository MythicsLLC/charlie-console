"""The iterators a component counts, and what moves each one on.

A person's rows are not each a thing of their own. One worker's four rows can
be one work relationship with four assignment changes in it, or two
relationships with two rows each, and nothing in the sheet says which but the
action each row carries. `{Iterator}` in a source key is the row's position in
the sheet and nothing else, so `{PersonNumber}_{Iterator}` gives that worker
four keys - four things, where Fusion holds one or two.

So a component can be given iterators of its own, as many as it needs, each
one written down as three answers:

    label       what it is called, which is how a source key names it:
                {Iterator:Relationship}
    attribute   the attribute whose value decides, e.g. ActionCode - one
                customer's tab calls it ACTION_TYPE, so it is chosen per
                component rather than assumed
    values      the values that move it on: REHIRE, GLB_XFER, LEG_EMP_CHG,
                as the customer's extract spells them

Every iterator starts at 1 on each person's first row and counts up from
there, so a key built from one identifies the same thing on every row that
belongs to it:

    PersonNumber  ActionCode   {Iterator:Relationship}
    1001          HIRE         1
    1001          PROMOTION    1
    1001          REHIRE       2
    1002          HIRE         1    <- a new person, so it starts again
    1002          GLB_XFER     2

Who a row belongs to is never asked: it is the person number, looked for
under the usual names (`PERSON_ATTRIBUTES`). A component that carries none -
and there are such tabs - counts down the sheet without starting again, and
the transform says so rather than letting the keys stand.

**An iterator with no values listed counts changes instead**: it moves on
whenever its attribute holds something other than what the row before it held
for the same person. That is what "one per assignment number" means, and
listing every assignment number a customer has is not an answer anybody can
type.

Nothing here is matched exactly. A value is matched with its case and its
inner spacing flattened (`key`), because one extract writes `Global Transfer`,
`GLOBAL TRANSFER` and `global  transfer` for a single event; a label is
matched more loosely still (`label_key`), so `{Iterator:relationship}` finds
`Relationship`.

What the count cannot know, it says rather than leaving it in the keys: an
iterator whose attribute is in no column of the sheet, a listed value the
column never holds, rows with no person number, and a component with no
person column at all. The transform reports them as notes; nothing here
raises, because a half-answered sheet still has to be seen.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

# The attributes a person's rows are grouped by, in the order they are looked
# for. Never asked: a row belongs to the person it names, and a component that
# names one names it under one of these.
PERSON_ATTRIBUTES = ("PersonNumber", "PersonId")
# The token an iterator is named by in a source key: {Iterator:Relationship}.
# Bare {Iterator} is left alone - it is the row's position in the sheet, which
# is what it has always been and what every key written before today is built
# from.
PREFIX = "Iterator:"
# How many of each, so a pasted spreadsheet cannot become the answer.
MAX_ITERATORS = 20
MAX_LABEL = 60
MAX_VALUES = 100
MAX_VALUE = 120
MAX_COLUMN = 200
# A label is the second half of a token, so it cannot hold what the token
# grammar is made of: braces, another colon, or the .dat's own delimiter.
BAD_LABEL = re.compile(r"[{}:|]")


def key(text: str) -> str:
    """A value as it is matched: trimmed and its inner runs of space
    collapsed to one, compared without regard to case."""
    return " ".join(str(text or "").split()).casefold()


def label_key(text: str) -> str:
    """A label as a source key finds it, which is looser still: spaces,
    underscores and hyphens count for nothing, so `{Iterator:work
    relationship}` names `Work_Relationship`."""
    return re.sub(r"[\s_-]+", "", str(text or "")).casefold()


def named(name: str) -> str:
    """The label a token names, or "" where the token is not an iterator's.

    `{Iterator}` on its own is not one: it is the row's position.
    """
    text = str(name or "").strip()
    if not text.casefold().startswith(PREFIX.casefold()):
        return ""
    return text[len(PREFIX) :].strip()


@dataclass(frozen=True)
class Spec:
    """One iterator, as the component's table holds it."""

    label: str
    attribute: str
    # Empty means every change of the attribute's value moves it on.
    values: tuple[str, ...] = ()

    @property
    def counts_changes(self) -> bool:
        return not self.values

    def moves_on(self, value: str) -> bool:
        """Whether a row holding this value opens the next one. Asked only of
        an iterator that lists values; a change-counting one needs the row
        before it, which one row cannot hold."""
        return key(value) in {key(v) for v in self.values}


def read(stored: Any) -> list[Spec]:
    """The iterators a stored list holds, skipping anything unlabelled.

    Read defensively: this is JSON on a row, written by a build that need not
    be this one, and a component with no iterators at all is the ordinary
    case rather than a problem.
    """
    out: list[Spec] = []
    seen: set[str] = set()
    for item in stored if isinstance(stored, list) else []:
        if not isinstance(item, Mapping):
            continue
        label = " ".join(str(item.get("label") or "").split())
        if not label or label_key(label) in seen:
            continue
        seen.add(label_key(label))
        raw = item.get("values")
        values = tuple(
            " ".join(str(v).split())
            for v in (raw if isinstance(raw, list) else [])
            if str(v).strip()
        )
        out.append(
            Spec(label=label, attribute=str(item.get("attribute") or "").strip(), values=values)
        )
        if len(out) >= MAX_ITERATORS:
            break
    return out


def looked_for() -> str:
    """The person attributes, as a note names them."""
    return " or ".join(PERSON_ATTRIBUTES)


@dataclass
class Count:
    """Where each iterator stands, person by person, as the rows go by.

    One of these per transform. `at` is called once per row, in the order the
    sheet holds them, and hands back what each iterator's token fills with on
    that row. It also keeps what it could not know, for the transform to
    report afterwards.
    """

    specs: Sequence[Spec]
    # label_key -> the sheet column its attribute is filled from, where the
    # sheet has one. An iterator whose attribute is in no column is still
    # counted - it stands at 1 for every person, which is honest - and said
    # about once rather than once per row.
    where: Mapping[str, str] = field(default_factory=dict)
    # The column each row's person is read from, "" where the component has
    # none.
    person: str = ""

    counts: dict[tuple[str, str], int] = field(default_factory=dict)
    held: dict[tuple[str, str], str] = field(default_factory=dict)
    people: set[str] = field(default_factory=set)
    # label_key -> the values its column was found holding, as they match.
    met: dict[str, set[str]] = field(default_factory=dict)
    personless: int = 0
    rows: int = 0

    def at(self, row: Mapping[str, str]) -> dict[str, str]:
        """What each iterator fills with on this row, by its label."""
        self.rows += 1
        who = row.get(self.person, "") if self.person else ""
        if not who:
            self.personless += 1
        self.people.add(who)
        out: dict[str, str] = {}
        for spec in self.specs:
            lk = label_key(spec.label)
            column = self.where.get(lk, "")
            value = row.get(column, "") if column else ""
            if column and value:
                self.met.setdefault(lk, set()).add(key(value))
            # Counted per person, so a new person's first row has no count
            # yet and starts at 1 by itself. Rows with no person at all share
            # the one nameless history, which is said about rather than
            # guessed at.
            at = (lk, who)
            count = self.counts.get(at, 0)
            if count == 0:
                # A person's first row is the first of everything, whatever
                # it says: a rehire with no hire before it in the file opens
                # one relationship, not two.
                count = 1
            elif spec.counts_changes:
                if key(value) != key(self.held.get(at, "")):
                    count += 1
            elif spec.moves_on(value):
                count += 1
            self.counts[at] = count
            self.held[at] = value
            out[spec.label] = str(count)
        return out

    def unmet(self, spec: Spec) -> list[str]:
        """The values this iterator counts on that its column never held.

        A misspelt code is the one way an iterator goes quietly wrong: it
        counts nothing, every row of a career keeps the same key, and the
        .dat loads one relationship where there were three.
        """
        met = self.met.get(label_key(spec.label), set())
        return [v for v in spec.values if key(v) not in met]
