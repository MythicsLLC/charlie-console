"""The iterators a component counts, what moves each one on, and what starts
it again.

A person's rows are not each a thing of their own. One worker's four rows can
be one work relationship with four assignment changes in it, or two
relationships with two rows each, and nothing in the sheet says which but the
action each row carries. `{Iterator}` in a source key is the row's position in
the sheet and nothing else, so `{PersonNumber}_{Iterator}` gives that worker
four keys - four things, where Fusion holds one or two.

So a component can be given iterators of its own, as many as it needs, each
one written down as four answers:

    label       what it is called, which is how a source key names it:
                {Iterator:Relationship}
    attribute   the attribute whose value decides, e.g. ActionCode - one
                customer's tab calls it ACTION_TYPE, so it is chosen per
                component rather than assumed
    values      the values that move it on: REHIRE, GLB_XFER, LEG_EMP_CHG,
                as the customer's extract spells them
    reset_on    the attributes whose value, or whose combination of values,
                starts the count again at 1 - chosen the same way, because
                what a count belongs to is the customer's business too

An iterator starts at 1 on the first row of each combination its `reset_on`
attributes hold, and counts up from there, so a key built from one identifies
the same thing on every row that belongs to it:

    PersonNumber  ActionCode   {Iterator:Relationship}
    1001          HIRE         1
    1001          PROMOTION    1
    1001          REHIRE       2
    1002          HIRE         1    <- another PersonNumber, so it starts again
    1002          GLB_XFER     2

More than one attribute can start it again, and then it is the combination
that counts: `reset_on` of PersonNumber and LegalEmployer gives each person a
count of their own inside each legal employer, and a row for the same person
under a different employer opens that employer's first one.

**Nothing in `reset_on` and nothing starts it again**: the count runs once
down the whole tab. That is a real answer for a sheet of one row per thing,
and a mistake on a sheet of careers, so the transform says which one it did
rather than leaving it in the keys.

**An iterator with no values listed counts changes instead**: it moves on
whenever its attribute holds something other than what the row before it held
in the same combination. That is what "one per assignment number" means, and
listing every assignment number a customer has is not an answer anybody can
type.

Nothing here is matched exactly. A value is matched with its case and its
inner spacing flattened (`key`), because one extract writes `Global Transfer`,
`GLOBAL TRANSFER` and `global  transfer` for a single event; a label is
matched more loosely still (`label_key`), so `{Iterator:relationship}` finds
`Relationship`. What starts a count again is matched the same way as a value:
`100023` and ` 100023 ` are one person.

What the count cannot know, it says rather than leaving it in the keys: an
iterator whose attribute is in no column of the sheet, a listed value the
column never holds, an attribute it is to start again on that is in no
column, rows blank in every one of them, and an iterator nothing starts again
at all. The transform reports them as notes; nothing here raises, because a
half-answered sheet still has to be seen.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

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
# How many attributes one count may start again on. A combination of more
# than a handful is not a combination anybody chose on purpose.
MAX_RESETS = 10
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


def _names(raw: Any, most: int) -> tuple[str, ...]:
    """A stored list of names, trimmed, blanks dropped and one spelling kept
    where the same name was stored twice."""
    out: list[str] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        name = " ".join(str(item).split())
        if not name or name.casefold() in seen:
            continue
        seen.add(name.casefold())
        out.append(name)
        if len(out) >= most:
            break
    return tuple(out)


@dataclass(frozen=True)
class Spec:
    """One iterator, as the component's table holds it."""

    label: str
    attribute: str
    # Empty means every change of the attribute's value moves it on.
    values: tuple[str, ...] = ()
    # The attributes whose combination of values the count belongs to, and on
    # a change of which it starts again at 1. Empty means nothing starts it
    # again: one count down the whole tab.
    reset_on: tuple[str, ...] = ()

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
    case rather than a problem. `reset_on` is read under either spelling,
    because the API writes Python's and a hand-written row may hold JSON's.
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
        resets = item.get("reset_on")
        if resets is None:
            resets = item.get("resetOn")
        out.append(
            Spec(
                label=label,
                attribute=str(item.get("attribute") or "").strip(),
                values=_names(item.get("values"), MAX_VALUES),
                reset_on=_names(resets, MAX_RESETS),
            )
        )
        if len(out) >= MAX_ITERATORS:
            break
    return out


@dataclass
class Count:
    """Where each iterator stands, combination by combination, as the rows go
    by.

    One of these per transform. `at` is called once per row, in the order the
    sheet holds them, and hands back what each iterator's token fills with on
    that row. It also keeps what it could not know, for the transform to
    report afterwards.
    """

    specs: Sequence[Spec]
    # label_key -> the sheet column its attribute is filled from, where the
    # sheet has one. An iterator whose attribute is in no column is still
    # counted - it stands at 1 for every combination, which is honest - and
    # said about once rather than once per row.
    where: Mapping[str, str] = field(default_factory=dict)
    # label_key -> the sheet columns the attributes it starts again on are
    # filled from, in the order the table lists them. Empty means nothing
    # starts it again, and it counts once down the whole tab.
    resets: Mapping[str, tuple[str, ...]] = field(default_factory=dict)

    # (label_key, the combination its reset columns held) -> where it stands.
    counts: dict[tuple[str, tuple[str, ...]], int] = field(default_factory=dict)
    held: dict[tuple[str, tuple[str, ...]], str] = field(default_factory=dict)
    # label_key -> the values its column was found holding, as they match.
    met: dict[str, set[str]] = field(default_factory=dict)
    # label_key -> rows blank in every column it starts again on.
    groupless: dict[str, int] = field(default_factory=dict)
    rows: int = 0

    def at(self, row: Mapping[str, str]) -> dict[str, str]:
        """What each iterator fills with on this row, by its label."""
        self.rows += 1
        out: dict[str, str] = {}
        for spec in self.specs:
            lk = label_key(spec.label)
            column = self.where.get(lk, "")
            value = row.get(column, "") if column else ""
            if column and value:
                self.met.setdefault(lk, set()).add(key(value))
            # What this row's count belongs to: the combination of values its
            # reset columns hold, matched the way every other value here is.
            # No columns and every row is the one group, which is one count
            # down the whole tab and said about rather than guessed at.
            columns = self.resets.get(lk, ())
            group = tuple(key(row.get(c, "")) for c in columns)
            if columns and not any(group):
                self.groupless[lk] = self.groupless.get(lk, 0) + 1
            at = (lk, group)
            count = self.counts.get(at, 0)
            if count == 0:
                # The first row of a combination is the first of everything,
                # whatever it says: a rehire with no hire before it in the
                # file opens one relationship, not two.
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
