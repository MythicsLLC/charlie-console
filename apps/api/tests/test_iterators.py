"""What a source key counts once a component has iterators of its own.

A person's rows are not each a thing of their own. One worker's five rows can
be three work relationships with assignment changes inside them, and nothing
in the sheet says so but the action each row carries - under whatever name
the customer's extract gives it, in whatever column that tab happens to use.

So the component is given a table: a label, the attribute that decides, the
values that move it on, and the attributes that start it again at 1.
`{Iterator:Relationship}` in a source key fills with where that count stands
on the row. An iterator with no values listed counts changes of its attribute
instead.

What starts a count again used to be assumed - the person number, looked for
under two names the code carried - so a count of anything a person has one of
per legal employer had nowhere to say so, and a tab with no person column had
no answer at all. It is chosen now, from the component's own attributes, and
more than one of them is a combination: PersonNumber with LegalEmployer gives
each person a count of their own inside each employer. None at all is one
count down the whole tab, which the transform says it did.

Bare `{Iterator}` is untouched throughout: it is the row's position in the
sheet, which is what every key written before this was built from.
"""

from typing import Any

from charlie.services import iterators
from charlie.services.transform import Attr, transform
from charlie.services.workbook import SheetData

ATTRS = [
    Attr("PersonNumber", "VARCHAR", True),
    Attr("ActionCode", "VARCHAR", False),
    Attr("AssignmentNumber", "VARCHAR", False),
    Attr("LegalEmployer", "VARCHAR", False),
    Attr("SourceSystemId", "VARCHAR", False),
]
KEYS = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator:Relationship}"}]
RELATIONSHIP: dict[str, Any] = {
    "label": "Relationship",
    "attribute": "ActionCode",
    "values": ["REHIRE", "GLB_TRANSFER", "LEG_EMP_CHG"],
    "reset_on": ["PersonNumber"],
}
# No values: every change of the attribute moves it on, which is the only
# answer anybody can give for a column of assignment numbers.
ASSIGNMENT: dict[str, Any] = {
    "label": "Assignment",
    "attribute": "AssignmentNumber",
    "values": [],
    "reset_on": ["PersonNumber"],
}

# One worker's history as an extract writes it, and a second worker after it.
# Two relationships' worth of changes, a change of legal employer, and the
# legal employer code cased the way a spreadsheet got it rather than the way
# it was typed into the table.
HISTORY = SheetData(
    headers=["PersonNumber", "ActionCode", "AssignmentNumber", "LegalEmployer"],
    rows=[
        ["100023", "HIRE", "A1", "LE1"],
        ["100023", "ASG_CHANGE", "A1", "LE1"],
        ["100023", "GLB_TRANSFER", "A2", "LE2"],
        ["100023", "ASG_CHANGE", "A2", "LE2"],
        ["100023", "leg_emp_chg", "A3", "LE2"],
        ["100045", "HIRE", "A9", "LE1"],
    ],
)


def ids(
    sheet: SheetData = HISTORY,
    held: list[Any] | None = None,
    keys: list[dict[str, str]] = KEYS,
    attrs: list[Attr] = ATTRS,
) -> list[str]:
    """What SourceSystemId comes out as, row by row."""
    result = transform(
        "Worker", attrs, sheet, keys, iterators=[RELATIONSHIP] if held is None else held
    )
    at = [a.name for a in attrs].index("SourceSystemId")
    return [row[at] for row in result.rows]


def notes(
    sheet: SheetData = HISTORY,
    held: list[Any] | None = None,
    keys: list[dict[str, str]] = KEYS,
    attrs: list[Attr] = ATTRS,
) -> list[str]:
    return transform(
        "Worker", attrs, sheet, keys, iterators=[RELATIONSHIP] if held is None else held
    ).notes


# ------------------------------------------------------------- what it counts
def test_a_listed_value_opens_the_next_one_and_everything_else_is_inside_it() -> None:
    assert ids() == [
        "100023_1",  # hired
        "100023_1",  # an assignment change, inside the relationship
        "100023_2",  # a global transfer opens the next one
        "100023_2",
        "100023_3",  # and a change of legal employer the one after
        "100045_1",  # a different worker, counted on their own
    ]


def test_the_count_starts_again_for_each_person() -> None:
    """The row number made the second worker's only row say 6, so their key
    named a sixth relationship of somebody else's career."""
    assert ids()[-1] == "100045_1"


def test_a_value_is_matched_however_the_sheet_cases_it() -> None:
    """`leg_emp_chg` in the sheet against `LEG_EMP_CHG` in the table: one
    extract writes a code three ways, and no analyst can list them all."""
    spaced = SheetData(
        headers=HISTORY.headers,
        rows=[[*row[:1], "  Glb_Transfer ", *row[2:]] for row in HISTORY.rows[2:3]],
    )
    assert ids(spaced) == ["100023_1"]  # the first row of a person, so still 1
    assert ids()[4] == "100023_3"


def test_bare_iterator_is_still_the_row_number() -> None:
    """Every source key written before today is built from it."""
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator}"}]
    assert ids(keys=keys) == [f"100023_{n}" for n in (1, 2, 3, 4, 5)] + ["100045_6"]


def test_a_component_with_no_iterators_counts_exactly_as_it_did() -> None:
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator}"}]
    assert ids(keys=keys, held=[]) == ids(keys=keys, held=None)
    assert notes(keys=keys, held=[]) == []


def test_a_history_that_starts_mid_career_still_counts_from_one() -> None:
    """An extract of this year's changes opens on a transfer, with the hire
    years out of scope. That transfer opens the first relationship this file
    knows about, not the second."""
    sheet = SheetData(headers=HISTORY.headers, rows=HISTORY.rows[2:])
    assert ids(sheet) == ["100023_1", "100023_1", "100023_2", "100045_1"]


# --------------------------------------------------------- more than one
def test_two_iterators_count_side_by_side_in_one_key() -> None:
    keys = [
        {
            "key": "SourceSystemId",
            "value": "{PersonNumber}_{Iterator:Relationship}_{Iterator:Assignment}",
        }
    ]
    assert ids(keys=keys, held=[RELATIONSHIP, ASSIGNMENT]) == [
        "100023_1_1",
        "100023_1_1",  # same assignment, same relationship
        "100023_2_2",  # transferred, and onto a new assignment
        "100023_2_2",
        "100023_3_3",
        "100045_1_1",
    ]


def test_an_iterator_with_no_values_counts_every_change_of_its_attribute() -> None:
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator:Assignment}"}]
    assert ids(keys=keys, held=[ASSIGNMENT]) == [
        "100023_1",
        "100023_1",
        "100023_2",
        "100023_2",
        "100023_3",
        "100045_1",
    ]


def test_a_label_is_found_however_the_key_writes_it() -> None:
    """`{Iterator:work relationship}` finds `Work_Relationship`: the label is
    a name somebody typed twice, in two boxes, days apart."""
    held = [{**RELATIONSHIP, "label": "Work_Relationship"}]
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator:work relationship}"}]
    assert ids(keys=keys, held=held) == ids()


def test_an_iterator_fills_another_source_key_that_names_it() -> None:
    """Source keys are filled in dependency order, so one built from another
    reads the count through it."""
    keys = [
        {"key": "AssignmentNumber", "value": "{PersonNumber}-{Iterator:Relationship}"},
        {"key": "SourceSystemId", "value": "ASG_{AssignmentNumber}"},
    ]
    assert ids(keys=keys) == [
        "ASG_100023-1",
        "ASG_100023-1",
        "ASG_100023-2",
        "ASG_100023-2",
        "ASG_100023-3",
        "ASG_100045-1",
    ]


# ------------------------------------------------- what the count cannot know
def test_an_attribute_in_no_column_of_the_sheet_is_said_about() -> None:
    held = [{**RELATIONSHIP, "attribute": "ACTION_TYPE"}]
    said = notes(held=held)
    assert any("ACTION_TYPE, which is in no column of this sheet" in n for n in said)
    assert any("stands at 1 on every row" in n for n in said)
    assert ids(held=held) == ["100023_1"] * 5 + ["100045_1"]


def test_an_iterator_with_no_attribute_chosen_is_said_about() -> None:
    said = notes(held=[{**RELATIONSHIP, "attribute": ""}])
    assert any("has no attribute chosen" in n for n in said)


def test_a_value_the_column_never_holds_is_said_about() -> None:
    """The one way an iterator goes quietly wrong: a code spelt the way the
    analyst remembers it rather than the way the extract writes it."""
    held = [{**RELATIONSHIP, "values": ["REHIRE", "GLOBAL TRANSFER"]}]
    said = notes(held=held)
    assert any("REHIRE, GLOBAL TRANSFER" in n and "nowhere in ActionCode" in n for n in said)
    # And it counted nothing, which is what the note is about.
    assert ids(held=held) == ["100023_1"] * 5 + ["100045_1"]


def test_a_value_the_column_does_hold_is_not_complained_about() -> None:
    said = notes(held=[{**RELATIONSHIP, "values": ["GLB_TRANSFER"]}])
    assert not any("nowhere in" in n for n in said)


def test_a_change_counting_iterator_is_never_told_it_listed_nothing() -> None:
    """It lists nothing on purpose, so there is nothing to miss."""
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator:Assignment}"}]
    assert notes(keys=keys, held=[ASSIGNMENT]) == []


def test_an_attribute_it_starts_again_on_that_the_sheet_has_no_column_for() -> None:
    """The answer is a column the extract does not carry, so there is nothing
    there to start the count again - and every key in the .dat is built on
    that answer."""
    attrs = [a for a in ATTRS if a.name != "PersonNumber"]
    sheet = SheetData(
        headers=["ActionCode", "AssignmentNumber", "LegalEmployer"],
        rows=[row[1:] for row in HISTORY.rows],
    )
    keys = [{"key": "SourceSystemId", "value": "W_{Iterator:Relationship}"}]
    said = notes(sheet, keys=keys, attrs=attrs)
    assert any("starts again on PersonNumber" in n and "in no column" in n for n in said)
    # One count down the whole tab, which is what the note says it is.
    assert ids(sheet, keys=keys, attrs=attrs) == ["W_1", "W_1", "W_2", "W_2", "W_3", "W_3"]


def test_an_iterator_nothing_starts_again_counts_once_down_the_whole_tab() -> None:
    """A real answer for a sheet of one row per thing, and a mistake on a
    sheet of careers, so it is said either way rather than guessed at."""
    held = [{**RELATIONSHIP, "reset_on": []}]
    said = notes(held=held)
    assert any("Nothing starts Relationship again" in n for n in said)
    assert any("counts once down the whole tab" in n for n in said)
    # The person number is still in the key - it is the count that belongs to
    # nothing, so the second worker's only row is the third relationship of a
    # career that is not theirs.
    assert ids(held=held) == [
        "100023_1",
        "100023_1",
        "100023_2",
        "100023_2",
        "100023_3",
        "100045_3",
    ]


def test_rows_blank_in_everything_it_starts_again_on_share_one_history() -> None:
    sheet = SheetData(
        headers=HISTORY.headers,
        rows=[
            ["", "HIRE", "A1", "LE1"],
            ["", "GLB_TRANSFER", "A2", "LE2"],
            ["100045", "HIRE", "A9", "LE1"],
        ],
    )
    said = notes(sheet)
    assert any("2 rows are blank in PersonNumber" in n for n in said)
    assert ids(sheet) == ["_1", "_2", "100045_1"]


def test_a_row_blank_in_only_one_of_a_combination_still_belongs_somewhere() -> None:
    """Blank is a value a combination can hold: ("", "LE1") is a thing to
    belong to, and only a row with nothing in any of them is the nameless
    history the note is about."""
    held = [{**RELATIONSHIP, "reset_on": ["PersonNumber", "LegalEmployer"]}]
    sheet = SheetData(
        headers=HISTORY.headers,
        rows=[["", "HIRE", "A1", "LE1"], ["", "REHIRE", "A2", "LE1"], ["", "HIRE", "A3", "LE2"]],
    )
    assert ids(sheet, held=held) == ["_1", "_2", "_1"]
    assert not any("blank in" in n for n in notes(sheet, held=held))


def test_a_key_naming_an_iterator_the_component_has_not_got_says_which() -> None:
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator:Assignment}"}]
    said = notes(keys=keys)
    assert any("{Iterator:Assignment}" in n and "has no iterator by that name" in n for n in said)
    assert any("Add it in the Iterators table" in n for n in said)
    # And it fills as blank rather than as something that looks right.
    assert ids(keys=keys) == ["100023_"] * 5 + ["100045_"]


def test_a_misspelt_attribute_token_is_still_reported_the_old_way() -> None:
    """The iterator note did not take the note for every other token with it."""
    keys = [{"key": "SourceSystemId", "value": "{PersonNumbr}_{Iterator:Relationship}"}]
    said = notes(keys=keys)
    assert any("{PersonNumbr}" in n and "neither a column in the sheet" in n for n in said)
    assert not any("has no iterator by that name" in n for n in said)


# ------------------------------------------- what starts the count again at 1
def test_a_combination_starts_the_count_again_for_each_of_its_values() -> None:
    """One count per person was the only answer there was. A person's rows
    under two legal employers are two careers as far as a relationship id
    goes, and the count has to begin again inside each of them."""
    held = [{**RELATIONSHIP, "reset_on": ["PersonNumber", "LegalEmployer"]}]
    assert ids(held=held) == [
        "100023_1",  # hired at LE1
        "100023_1",  # an assignment change, same person, same employer
        "100023_1",  # transferred: LE2's first row, so LE2's first one
        "100023_1",
        "100023_2",  # a change of legal employer code inside LE2
        "100045_1",  # another person at LE1, counted on their own
    ]


def test_each_iterator_starts_again_on_its_own_answer() -> None:
    """Two counts in one key, belonging to two different things: the
    relationship to the person, the assignment to the person's employer."""
    keys = [
        {
            "key": "SourceSystemId",
            "value": "{PersonNumber}_{Iterator:Relationship}_{Iterator:Assignment}",
        }
    ]
    held = [RELATIONSHIP, {**ASSIGNMENT, "reset_on": ["PersonNumber", "LegalEmployer"]}]
    assert ids(keys=keys, held=held) == [
        "100023_1_1",
        "100023_1_1",
        "100023_2_1",  # a new employer, so the assignment count begins again
        "100023_2_1",
        "100023_3_2",
        "100045_1_1",
    ]


def test_what_starts_it_again_is_matched_the_way_every_value_here_is() -> None:
    """`100023` and ` 100023 ` are one person: a spreadsheet pads a column
    and nobody looking at it can see that it did."""
    sheet = SheetData(
        headers=HISTORY.headers,
        rows=[["100023", "HIRE", "A1", "LE1"], [" 100023 ", "REHIRE", "A2", "LE1"]],
    )
    # The second row is this person's second relationship, not a new
    # person's first: matched exactly, both would stand at 1.
    assert ids(sheet) == ["100023_1", "100023_2"]


def test_the_count_starts_again_on_a_mapped_column_by_the_attributes_name() -> None:
    """The answer is an attribute, and an attribute is filled from whatever
    column was mapped to it - which is how the sheet is read everywhere else
    in here."""
    attrs = [
        Attr("PersonNumber", "VARCHAR", True, source="EMP_ID"),
        Attr("ActionCode", "VARCHAR", False),
        Attr("SourceSystemId", "VARCHAR", False),
    ]
    sheet = SheetData(
        headers=["EMP_ID", "ActionCode"],
        rows=[["100023", "HIRE"], ["100023", "REHIRE"], ["100045", "HIRE"]],
    )
    # The key names the column, as a source key always has; what the count
    # starts again on names the attribute, as the table always has.
    keys = [{"key": "SourceSystemId", "value": "{EMP_ID}_{Iterator:Relationship}"}]
    assert ids(sheet, keys=keys, attrs=attrs) == ["100023_1", "100023_2", "100045_1"]
    assert not any("in no column" in n for n in notes(sheet, keys=keys, attrs=attrs))


# --------------------------------------------------------- reading the table
def test_a_table_is_read_as_defensively_as_a_json_column_has_to_be() -> None:
    held = iterators.read(
        [
            {
                "label": "  Relationship  ",
                "attribute": " ActionCode ",
                "values": [" REHIRE ", ""],
                "reset_on": [" PersonNumber ", "", "personnumber"],
            },
            {"label": "relationship", "attribute": "Other"},  # the same label again
            {"label": "", "attribute": "ActionCode"},  # nothing to name it by
            "not a row at all",
            {"label": "Assignment", "values": "REHIRE", "reset_on": "PersonNumber"},  # not lists
        ]
    )
    assert [(s.label, s.attribute, s.values, s.reset_on) for s in held] == [
        # The same name twice is one name, kept as it was first written.
        ("Relationship", "ActionCode", ("REHIRE",), ("PersonNumber",)),
        ("Assignment", "", (), ()),
    ]
    assert iterators.read(None) == []
    assert iterators.read({"label": "Relationship"}) == []


def test_what_starts_a_count_again_is_read_under_either_spelling() -> None:
    """The API writes Python's `reset_on`; a row written by hand, or by a
    client that sent back the JSON it read, holds `resetOn`."""
    camel = iterators.read([{"label": "Relationship", "resetOn": ["PersonNumber"]}])
    assert camel[0].reset_on == ("PersonNumber",)


def test_no_more_resets_are_read_than_a_combination_anybody_chose() -> None:
    too_many = [{"label": "Relationship", "reset_on": [f"A{n}" for n in range(50)]}]
    assert len(iterators.read(too_many)[0].reset_on) == iterators.MAX_RESETS


def test_no_more_iterators_are_read_than_a_component_may_have() -> None:
    too_many = [{"label": f"I{n}", "attribute": "ActionCode"} for n in range(50)]
    assert len(iterators.read(too_many)) == iterators.MAX_ITERATORS


def test_only_an_iterator_token_names_an_iterator() -> None:
    assert iterators.named("Iterator:Relationship") == "Relationship"
    assert iterators.named("iterator: Work Relationship") == "Work Relationship"
    assert iterators.named("Iterator") == ""
    assert iterators.named("PersonNumber") == ""
    assert iterators.named("") == ""
