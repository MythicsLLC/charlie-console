"""What {Iterator} counts once a workspace has been told the customer's words
for a hire, a rehire, a global transfer, a change of legal employer and an
assignment change.

A rehire, a global transfer and a change of legal employer each open the next
work relationship; an assignment change happens inside the one it is already
in. A hire opens a person's first, which their first row is counted as
whatever its action says, so naming one moves no count. So one worker's five
rows are not five relationships, which is what the row number made them.
"""

from typing import Any

from charlie.services import actions
from charlie.services.transform import Attr, transform
from charlie.services.workbook import SheetData

ATTRS = [
    Attr("PersonNumber", "VARCHAR", True),
    Attr("ActionCode", "VARCHAR", False),
    Attr("SourceSystemId", "VARCHAR", False),
]
KEYS = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator}"}]
CODES: dict[str, Any] = {
    "hire": ["HIRE"],
    "rehire": ["REHIRE"],
    "global_transfer": ["GLB_TRANSFER"],
    "change_legal_employer": ["CHANGE_LEGAL_EMPLOYER"],
    "assignment_change": ["ASG_CHANGE"],
}

# One worker's history, in the order an extract writes it, and a second
# worker after it: the count has to start again for them.
HISTORY = SheetData(
    headers=["PersonNumber", "ActionCode"],
    rows=[
        ["100023", "HIRE"],
        ["100023", "ASG_CHANGE"],
        ["100023", "GLB_TRANSFER"],
        ["100023", "ASG_CHANGE"],
        ["100023", "CHANGE_LEGAL_EMPLOYER"],
        ["100045", "HIRE"],
    ],
)


def ids(
    sheet: SheetData = HISTORY,
    codes: dict[str, Any] | None = CODES,
    columns: dict[str, str] | None = None,
    attrs: list[Attr] = ATTRS,
) -> list[str]:
    result = transform("Worker", attrs, sheet, KEYS, action_codes=codes, action_columns=columns)
    return [row[len(attrs) - 1] for row in result.rows]


def notes(sheet: SheetData = HISTORY, codes: dict[str, Any] | None = CODES) -> list[str]:
    return transform("Worker", ATTRS, sheet, KEYS, action_codes=codes).notes


# ------------------------------------------------------------- what it counts
def test_either_transfer_opens_the_next_one_and_a_change_happens_inside_it() -> None:
    assert ids() == [
        "100023_1",
        "100023_1",
        "100023_2",
        "100023_2",
        "100023_3",
        "100045_1",
    ]


def test_each_person_is_counted_on_their_own() -> None:
    """Two workers hired in the same file are each their own first
    relationship. The row number made the second one's key say 6."""
    assert ids()[-1] == "100045_1"


def test_the_row_number_is_what_it_was_until_somebody_says_otherwise() -> None:
    assert ids(codes=None) == [f"100023_{n}" for n in (1, 2, 3, 4, 5)] + ["100045_6"]
    assert ids(codes={}) == ids(codes=None)


def test_a_history_that_starts_mid_career_still_counts_from_one() -> None:
    """An extract of this year's changes carries the assignment changes and
    not the hire before them. Numbering that relationship 0 keys it to
    nothing."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "ASG_CHANGE"], ["100023", "ASG_CHANGE"]],
    )
    assert ids(sheet) == ["100023_1", "100023_1"]


def test_codes_are_matched_without_case_or_extra_space() -> None:
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "new  hire"], ["100023", "Asg Change"], ["100023", "RE  HIRE"]],
    )
    codes = {"hire": ["New Hire"], "rehire": ["Re Hire"], "assignment_change": ["ASG CHANGE"]}
    assert ids(sheet, codes) == ["100023_1", "100023_1", "100023_2"]


def test_a_code_named_twice_opens_a_relationship() -> None:
    """Named under Rehire and under Assignment change both: a relationship
    that was started cannot also be a change within itself."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"], rows=[["100023", "REHIRE"], ["100023", "REHIRE"]]
    )
    assert ids(sheet, {"rehire": ["REHIRE"], "assignment_change": ["REHIRE"]}) == [
        "100023_1",
        "100023_2",
    ]


def test_a_hire_opens_nothing_after_a_person_s_first_row_and_is_still_named() -> None:
    """Three of the boxes move the count on, and Hire is not one of them: a
    hire opens a person's *first* relationship, and their first row counts as
    1 by being the first. The box is still worth filling in - it is what
    keeps a hire off the list of actions nobody named, which is the one thing
    that says a code was missed."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"], rows=[["100023", "HIRE"], ["100023", "HIRE"]]
    )
    named = {"hire": ["HIRE"]}
    assert ids(sheet, named) == ["100023_1", "100023_1"]
    assert not any("has not named" in note for note in notes(sheet, named))
    # Left out of every box, the same two rows count the same way - and are
    # reported, because one of them might have been a hire spelt a second way.
    unnamed = {"rehire": ["REHIRE"]}
    assert ids(sheet, unnamed) == ["100023_1", "100023_1"]
    assert any("has not named (HIRE (2 rows))" in note for note in notes(sheet, unnamed))


def test_a_change_of_legal_employer_opens_the_next_one_like_a_transfer() -> None:
    """The customer's third way of writing "this history moves on to another
    employer", beside Rehire and Global transfer."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "HIRE"], ["100023", "LEG_EMP_CHG"], ["100023", "ASG_CHANGE"]],
    )
    codes = {
        "hire": ["HIRE"],
        "change_legal_employer": ["LEG_EMP_CHG"],
        "assignment_change": ["ASG_CHANGE"],
    }
    assert ids(sheet, codes) == ["100023_1", "100023_2", "100023_2"]


def test_two_words_for_a_hire_are_both_a_hire() -> None:
    """Employees and contingent workers were added by different programs, so
    a hire carries two codes. Both are named, so neither is reported."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "HIRE"], ["100045", "ADD_CWK"], ["100045", "ASG_CHANGE"]],
    )
    codes = {"hire": ["HIRE", "ADD_CWK"], "assignment_change": ["ASG_CHANGE"]}
    assert ids(sheet, codes) == ["100023_1", "100045_1", "100045_1"]
    assert not any("has not named" in note for note in notes(sheet, codes))


def test_what_the_pod_maps_the_value_to_is_what_is_counted() -> None:
    """A transformation file is what the value should have been, and it is
    applied before anything reads the cell (`services/value_maps`)."""
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "HIRE_OLD"], ["100023", "ASG_CHANGE"]],
    )
    result = transform(
        "Worker",
        ATTRS,
        sheet,
        KEYS,
        {("ActionCode", "HIRE_OLD"): "HIRE"},
        action_codes=CODES,
    )
    assert [row[2] for row in result.rows] == ["100023_1", "100023_1"]


def test_a_prefixed_person_number_is_counted_by_the_value_on_the_sheet() -> None:
    """The count is grouped by the row's own column, read before a template
    has filled anything: a source key prefixing PersonNumber is still one
    person's history, and the prefix is on the key it builds."""
    keys = [
        {"key": "PersonNumber", "value": "P{PersonNumber}"},
        {"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator}"},
    ]
    result = transform("Worker", ATTRS, HISTORY, keys, action_codes=CODES)
    assert [row[2] for row in result.rows][:3] == ["P100023_1", "P100023_1", "P100023_2"]


# -------------------------------------------------------------------- notes
def test_it_says_what_the_count_was_read_from() -> None:
    said = notes()
    assert any("{Iterator} counts each person's work relationship" in note for note in said)
    assert any("Hire (HIRE)" in note and "ActionCode" in note for note in said)


def test_an_action_nobody_named_is_counted_inside_the_one_it_is_in_and_reported() -> None:
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "HIRE"], ["100023", "TERMINATION"], ["100023", "ASG_CHANGE"]],
    )
    assert ids(sheet) == ["100023_1", "100023_1", "100023_1"]
    said = notes(sheet)
    assert any("has not named (TERMINATION (1 row))" in note for note in said)


def test_a_sheet_with_no_action_column_says_so_rather_than_counting_rows_quietly() -> None:
    attrs = [ATTRS[0], ATTRS[2]]
    sheet = SheetData(headers=["PersonNumber"], rows=[["100023"], ["100023"]])
    result = transform("Worker", attrs, sheet, KEYS, action_codes=CODES)
    assert [row[1] for row in result.rows] == ["100023_1", "100023_2"]
    assert any("has no ActionCode or Action or ActionType column" in note for note in result.notes)
    assert any("{Iterator} is the row number" in note for note in result.notes)


def test_codes_named_for_a_component_whose_keys_never_count_them_says_so() -> None:
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}"}]
    result = transform("Worker", ATTRS, HISTORY, keys, action_codes=CODES)
    assert any("no source key of Worker uses {Iterator}" in note for note in result.notes)


def test_a_column_the_template_has_no_attribute_for_still_counts() -> None:
    """`column` is every header the sheet holds, not only the ones an
    attribute is filled from."""
    attrs = [ATTRS[0], ATTRS[2]]
    result = transform("Worker", attrs, HISTORY, KEYS, action_codes=CODES)
    assert [row[1] for row in result.rows][:3] == ["100023_1", "100023_1", "100023_2"]


# -------------------------------------------------- the column to read it in
# Which column holds the action is each component's own business - one tab
# writes ActionCode and the next writes ACTION_TYPE - while what the count
# starts again for is never asked: it is the person number, because a work
# relationship belongs to a person.
ASSIGNMENT = [
    Attr("PersonNumber", "VARCHAR", True),
    Attr("ACTION_TYPE", "VARCHAR", False),
    Attr("SourceSystemId", "VARCHAR", False),
]
ASSIGNMENTS = SheetData(
    headers=["PersonNumber", "ACTION_TYPE"],
    rows=[
        ["100023", "HIRE"],
        ["100023", "ASG_CHANGE"],
        ["100023", "GLB_TRANSFER"],
        ["100045", "HIRE"],
    ],
)
CHOSEN = {"action": "ACTION_TYPE"}
ASSIGNMENT_KEYS = [{"key": "SourceSystemId", "value": "{PersonNumber}_{Iterator}"}]


def test_a_component_says_which_column_holds_the_action() -> None:
    result = transform(
        "Assignment",
        ASSIGNMENT,
        ASSIGNMENTS,
        ASSIGNMENT_KEYS,
        action_codes=CODES,
        action_columns=CHOSEN,
    )
    assert [row[2] for row in result.rows] == ["100023_1", "100023_1", "100023_2", "100045_1"]
    assert any("read from ACTION_TYPE per PersonNumber" in note for note in result.notes)


def test_the_usual_names_are_looked_for_where_a_component_has_not_said() -> None:
    attrs = [ASSIGNMENT[0], Attr("ActionCode", "VARCHAR", False), ASSIGNMENT[2]]
    sheet = SheetData(
        headers=["PersonNumber", "ActionCode"],
        rows=[["100023", "HIRE"], ["100023", "ASG_CHANGE"], ["100045", "HIRE"]],
    )
    result = transform("Assignment", attrs, sheet, ASSIGNMENT_KEYS, action_codes=CODES)
    assert [row[2] for row in result.rows] == ["100023_1", "100023_1", "100045_1"]


def test_a_chosen_column_that_is_not_in_the_sheet_is_reported_not_guessed_past() -> None:
    """The guess is what choosing replaced, so it is not quietly put back."""
    result = transform(
        "Worker",
        ATTRS,
        HISTORY,
        KEYS,
        action_codes=CODES,
        action_columns={"action": "EVENT_CODE"},
    )
    assert [row[2] for row in result.rows][:2] == ["100023_1", "100023_2"]
    assert any("the sheet has no EVENT_CODE column" in note for note in result.notes)


def test_nobody_is_asked_what_the_count_starts_again_for() -> None:
    """It is the person number wherever the count is taken, so a column named
    for it in the stored answer is not a second question - it is ignored."""
    assert ids(columns={"action": "", "count_by": "AssignmentNumber"}) == ids()
    assert ids(columns={}) == ids()


# ----------------------------------------------------------- the codes stored
def test_codes_are_read_from_text_or_a_list_and_held_once_each() -> None:
    assert actions.codes("HIRE, NEW HIRE\nhire ,, ") == ["HIRE", "NEW HIRE"]
    assert actions.codes(["HIRE", " ", "Hire"]) == ["HIRE"]
    assert actions.codes(None) == [] and actions.codes("") == []


def test_more_codes_than_anybody_typed_are_capped() -> None:
    assert len(actions.codes(",".join(f"CODE{n}" for n in range(200)))) == actions.MAX_CODES


def test_anything_that_is_not_codes_reads_as_none_rather_than_raising() -> None:
    assert actions.of("nonsense") == {event: [] for event in actions.EVENTS}
    assert actions.of({"hire": "HIRE"}) == {
        "hire": ["HIRE"],
        "rehire": [],
        "global_transfer": [],
        "change_legal_employer": [],
        "assignment_change": [],
    }
    assert not actions.named(actions.of(None))


def test_the_column_a_component_chose_is_read_back_as_typed() -> None:
    chosen = actions.columns_of({"action": "  ACTION_TYPE "})
    assert chosen == actions.Columns("ACTION_TYPE")
    assert actions.columns_of(None) == actions.Columns("")
    assert actions.columns_of("nonsense") == actions.Columns("")
    assert actions.columns_dumped(chosen) == {"action": "ACTION_TYPE"}


def test_a_column_is_looked_for_under_the_name_chosen_or_the_usual_ones() -> None:
    assert actions.looked_for("EVENT", actions.ACTION_ATTRIBUTES) == ("EVENT",)
    assert actions.looked_for("", actions.ACTION_ATTRIBUTES) == actions.ACTION_ATTRIBUTES


def test_the_codes_are_said_the_way_a_note_spells_them() -> None:
    said = actions.said(actions.of({"hire": ["HIRE", "ADD_CWK"], "rehire": []}))
    assert said == "Hire (HIRE, ADD_CWK)"
