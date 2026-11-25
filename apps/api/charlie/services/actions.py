"""What this customer calls the events a worker's history moves on at, and
the count a source key is built from.

Five events are held; three are asked for, because three move the count on.

A person's rows are not each a thing of their own. A rehire opens a work
relationship, an assignment change happens *inside* the one it is already in,
and a global transfer opens the next one - so the number that tells one of a
person's relationships from another is not the row's position in the sheet.
`{Iterator}` was that position, and nothing else: a sheet of four rows gave
`100023_1` to the first and `100023_4` to the fourth whether those four rows
were four people or one person's whole career, and a key built that way
identifies a relationship nobody has.

What a rehire is *called* is the customer's business. One legacy system
writes REHIRE, the next RE-HIRE, the one after that HIRE again, and the one
after that two codes for it because employees and contingent workers were
added by different programs. So the console is told, in the Source Keys
step, and the count follows from the answer:

    Rehire                   opens the next one    the count goes up
    Global transfer          opens the next one    the count goes up
    Change legal employer    opens the next one    the count goes up
    Hire                     opens the first one   the count is 1 already
    Assignment change        happens inside one    the count stands
    anything else            happens inside one    the count stands

Only three of them move the count on, **and only those three are asked
for** (`STARTS`, and the dialog that fills them in). A hire is where a
person's history begins, so the row carrying it is that person's first row,
and a person's first row counts as 1 by being the first whatever its action
says (`Count.at`); an assignment
change happens inside the relationship its row is written against, which is
also what every action nobody named does. So neither word ever moved a
number, and the only thing either of them changed was whether the transform
listed that action among the ones it had counted inside a relationship -
which is not a question worth putting to an analyst as a box to fill in.
The transform lists them regardless, so a rehire spelt a second way is
still there to be seen.

Both are still read, held and reported, because a workspace answered while
the dialog asked for five keeps its words: nothing drops an answer somebody
gave, and the dialog goes on showing those two wherever they hold anything
(`ActionCodesEditor`).

A code nobody named is counted as "inside one" rather than as a new one. A
hire, a termination, a leave, a data correction - every action a customer's
extract carries that none of the three names - belongs to the relationship
it is written against, and treating an unnamed code as a new relationship
would split one person's history on a word the console was never told
about. They are reported, so a rehire or a transfer spelt a way nobody
typed is visible rather than silently folded in (`services/transform`).

The codes are the customer's words, compared without case and without
caring how much space is between them: a cell reading `New  Hire` is the
`NEW HIRE` somebody typed here. They are stored as typed, because what is
read back has to be what was answered.

**The words belong to the workspace; the action column to the component.**
One extract is written by one legacy system, so a hire is the same word on
the Worker tab and on the Assignment tab, and typing it four times for the
four components of Worker is four chances to type it differently. Which
column *holds* the action is each component's own business, though - one
tab writes ActionCode and the next writes ACTION_TYPE - so each component
says so (`Columns`), with "" meaning the usual names, looked for in the
order `ACTION_ATTRIBUTES` gives them.

Whose rows these are is not a question: it is the person number, on every
component and every tab, because the count is what tells one of a
*person's* relationships from another. So nobody is asked
(`PERSON_ATTRIBUTES`), and a sheet carrying no person number is reported
rather than counted by something else.

**What the count cannot know, it says.** Three things make a count wrong
without making it look wrong, so each of them is reported rather than left
in the .dat to be found in Fusion:

- a row whose action cell is *empty*. An unnamed code is a word somebody can
  go and name; a blank cell is the extract saying nothing at all, and folding
  it into the relationship its row sits in is a guess (`Count.blank`);
- a row carrying *no person*. There is no history to count it in, and the
  rows that carry none are not known to be one person's, so a key built
  from them identifies nobody (`Count.personless`);
- a person's rows arriving *out of date order*. The count follows the order
  the sheet holds, because that is the order the .dat is written in and the
  only order a row can be given a number in while it is read. A sheet
  sorted newest first therefore numbers a career backwards, and only the
  effective dates say so (`Count.backwards`).

Nothing here changes a count. Each is a sentence in the transform's notes,
where the analyst can fix the extract and run it again.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

HIRE = "hire"
REHIRE = "rehire"
GLOBAL_TRANSFER = "global_transfer"
CHANGE_LEGAL_EMPLOYER = "change_legal_employer"
ASSIGNMENT_CHANGE = "assignment_change"

# Every event a history is made of, in the order they are spoken of. All
# five are read back and held; two of them are no longer asked for, and the
# module docstring says why.
EVENTS = (HIRE, REHIRE, GLOBAL_TRANSFER, CHANGE_LEGAL_EMPLOYER, ASSIGNMENT_CHANGE)
# The ones that open the *next* work relationship, and so move the count on -
# which is also the three the dialog asks for, because moving the count on is
# the only thing an answer here does. A hire is not among them: it opens a
# person's first, which their first row is counted as anyway. A code named
# under one of these and under another event too opens one - a relationship
# that was started cannot also be a change within itself.
STARTS = (REHIRE, GLOBAL_TRANSFER, CHANGE_LEGAL_EMPLOYER)
# What each is called where somebody reads it: notes, and the dialog.
LABELS = {
    HIRE: "Hire",
    REHIRE: "Rehire",
    GLOBAL_TRANSFER: "Global transfer",
    CHANGE_LEGAL_EMPLOYER: "Change legal employer",
    ASSIGNMENT_CHANGE: "Assignment change",
}

# The HDL attributes the count is read from where a component has not said,
# by the name the template spells them, matched loosely
# (`services/workbook.normalize`) because an instance writing `Action Code`
# means the same attribute. The first one a component carries is the one
# used; a component whose columns are named otherwise says so (`Columns`).
ACTION_ATTRIBUTES = ("ActionCode", "Action", "ActionType")
# And what the count starts again for, which is never anything else: a work
# relationship belongs to a person, so one person's history is what is being
# numbered. Nobody is asked, on any component.
PERSON_ATTRIBUTES = ("PersonNumber", "PersonId")
# The attribute a person's rows are expected to run in the order of, where
# the sheet carries one of them. Nothing is read from it and no count is
# taken from it: it is only how the count can tell that the sheet it is
# reading runs the other way (`Count.saw`). Most specific first, because a
# component carrying both EffectiveStartDate and StartDate means the first.
EFFECTIVE_ATTRIBUTES = ("EffectiveStartDate", "EffectiveDate", "ActionDate", "StartDate")
# What a chosen column may be called. A name, not an essay.
MAX_COLUMN = 200

# A box holds a handful of codes for one event, each a code and not an
# essay. Past this is a mistake - a pasted column, or the wrong box - and a
# cap says so while there is still something to read.
MAX_CODES = 50
MAX_CODE = 120

# How many *different* unnamed actions one sheet is remembered by. The note
# shows a handful of them, and a column of free text - a reason typed per
# row, where an action code was expected - would otherwise be held a
# million strings deep to say the same sentence. Rows past this are counted
# rather than named (`Count.unnamed_over`).
MAX_UNNAMED = 200

SEPARATORS = re.compile(r"[,\n]")
# A date as this console writes one, which is the only shape a date can be
# compared in here: `services/transform.hdl_date` pads every part, so
# YYYY/MM/DD sorts as text exactly as it sorts as a day. A value in any
# other shape - a date the column could not read, a blank, a number -
# settles nothing about the order and is passed over rather than guessed at.
WHEN = re.compile(r"\d{4}/\d{2}/\d{2}")


def key(code: str) -> str:
    """What a code is matched by: no case, and one space where there were
    several. A customer's cell and the box somebody typed into are both
    written by hand."""
    return " ".join(str(code).split()).casefold()


def codes(value: object) -> list[str]:
    """One event's codes, from the list the column holds or the text a field
    was filled in with.

    Blanks go, the order typed is kept, and a code named twice is held once -
    by the same comparison the rows are read with, so `HIRE` and `hire` are
    not two codes.
    """
    parts: Sequence[object] = (
        value if isinstance(value, list) else SEPARATORS.split(str(value or ""))
    )
    out: list[str] = []
    seen: set[str] = set()
    for part in parts:
        code = str(part).strip()[:MAX_CODE]
        if not code or key(code) in seen:
            continue
        seen.add(key(code))
        out.append(code)
    return out[:MAX_CODES]


def of(stored: object) -> dict[str, list[str]]:
    """The codes as the column holds them, and as the browser reads them.

    Anything that is not a list of codes is read as none for that event
    rather than raised over: what is stored was cleaned on the way in, and a
    transform is no place to discover otherwise.
    """
    held = stored if isinstance(stored, Mapping) else {}
    return {event: codes(held.get(event)) for event in EVENTS}


def named(held: Mapping[str, Sequence[str]]) -> bool:
    """Whether this component has been told anything at all. Nothing named is
    what every component means today: the count is the row's position, as it
    always was."""
    return any(held.get(event) for event in EVENTS)


@dataclass
class Count:
    """Each person's count, as the rows are read in the order the sheet
    holds them.

    One of these per transform: it is the reading of one sheet, and it
    carries what it could not read as well as what it counted.
    """

    # The codes that open the next relationship, and every code named at
    # all - a hire among them, which is named and does not open one - each
    # as `key` spells it.
    starts: frozenset[str]
    held: frozenset[str]
    # Where each person stands, by the value that identifies them.
    counts: dict[str, int] = field(default_factory=dict)
    # The actions this component was not told about, by the customer's own
    # spelling and in the order they were first met, with how many rows hold
    # each.
    unnamed: dict[str, int] = field(default_factory=dict)
    # Rows holding an unnamed action past the first `MAX_UNNAMED` different
    # ones: counted, because they are still rows nobody named, and not
    # named, because the sheet has stopped carrying action codes.
    unnamed_over: int = 0
    # Rows whose action cell is empty. Not an unnamed code - there is no
    # word to go and name - and not nothing either: an empty cell is the
    # extract declining to say whether a relationship was opened.
    blank: int = 0
    # Rows carrying no person. Counted together, because that is the only
    # thing left to do with them, and reported, because a key built from
    # one of them identifies nobody.
    personless: int = 0
    # The furthest date each person's rows have reached, and how many of
    # their rows arrived before it. A sheet sorted newest first numbers a
    # career backwards and nothing else notices.
    saw: dict[str, str] = field(default_factory=dict)
    backwards: dict[str, int] = field(default_factory=dict)

    def at(self, person: str, action: str, when: str = "") -> int:
        """The count for this row: the person's next relationship where the
        action opens one, the one they are in where it does not.

        A person's first row counts as 1 whatever its action says. A sheet
        can start mid-history - an extract of this year's changes carries the
        assignment changes and not the hire that came before them - and
        numbering that person's first relationship 0 keys it to nothing. It
        is also why a hire is not in `STARTS`: the row that carries one is a
        person's first, and the first is 1 by being the first.

        `when` is the row's effective date as the .dat spells it, where the
        sheet carries one. It moves no count and never can - a row is
        numbered as it is read, and it is read where the sheet put it - but
        it is what lets the count say that the sheet runs the other way
        round from the history it is counting.
        """
        code = key(action)
        if not code:
            self.blank += 1
        elif code not in self.held:
            written = " ".join(action.split())
            if written in self.unnamed or len(self.unnamed) < MAX_UNNAMED:
                self.unnamed[written] = self.unnamed.get(written, 0) + 1
            else:
                self.unnamed_over += 1
        if not person:
            self.personless += 1
        count = self.counts.get(person, 0)
        # Both at once on a person's first row - a rehire with no hire before
        # it in the file - opens one relationship and not two.
        if code in self.starts or count == 0:
            count += 1
        self.counts[person] = count
        # Whose history this is has to be known before its order can mean
        # anything: the rows carrying no person are not one person's rows,
        # and comparing their dates to each other would report an order
        # that was never claimed.
        if person and WHEN.fullmatch(when):
            # The furthest reached, not the last read, so a sheet that runs
            # backwards reports every row that goes back rather than only
            # the first.
            furthest = self.saw.get(person, "")
            if furthest and when < furthest:
                self.backwards[person] = self.backwards.get(person, 0) + 1
            else:
                self.saw[person] = when
        return count


@dataclass(frozen=True)
class Columns:
    """Where one component reads the action: the column holding it.

    Empty is what every component means until somebody chooses: the usual
    names are looked for instead. A name given is looked for and nothing
    else is - a column chosen and not in the sheet is reported, not quietly
    swapped for a guess, because the guess is what the choice was made to
    replace.

    One field, and the dataclass stays, because what the count starts again
    for is not the other half of this question: it is the person number
    wherever the count is taken.
    """

    action: str = ""


def columns_of(stored: object) -> Columns:
    """A component's chosen column, as the column holds it."""
    held = stored if isinstance(stored, Mapping) else {}
    return Columns(action=str(held.get("action") or "").strip()[:MAX_COLUMN])


def columns_dumped(columns: Columns) -> dict[str, str]:
    """The chosen column as the column holds it, and as the browser reads it."""
    return {"action": columns.action}


def looked_for(chosen: str, usual: tuple[str, ...]) -> tuple[str, ...]:
    """The names a column is looked for under: the one chosen, or the usual
    ones where nothing was."""
    return (chosen,) if chosen else usual


def counting(held: Mapping[str, Sequence[str]]) -> Count:
    """A count over the codes this component was told, ready to read rows."""
    starts = {key(code) for event in STARTS for code in held.get(event, ())}
    every = {key(code) for event in EVENTS for code in held.get(event, ())}
    return Count(starts=frozenset(starts), held=frozenset(every))


def said(held: Mapping[str, Sequence[str]]) -> str:
    """The codes as a note spells them, e.g. "Hire (HIRE, NEW HIRE),
    Assignment change (ASG_CHANGE)". Only the events that were answered."""
    return ", ".join(
        f"{LABELS[event]} ({', '.join(held[event])})" for event in EVENTS if held.get(event)
    )
