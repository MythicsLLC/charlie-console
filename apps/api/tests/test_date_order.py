"""Which way round a column's dates are written, and the rule that depends
on the answer (a0026).

A customer's workbook carries dates in whatever its author used, and two
numbers before a year do not say which is the month. Until now anything that
was not day first failed to convert, the typed column was left NULL, and the
text was kept aside as unreadable - so a rule guarding on `IS NOT NULL` found
nothing to flag and the run passed. That silence is what these are about.
"""

from datetime import date, datetime
from typing import Any

import pytest

from charlie.services import customer_data
from charlie.services.transform import Attr, SheetData, date_order, format_value, transform

# The shape the problem arrived in: an Oracle end-of-time sentinel and a US
# date, in a file where nothing else says which way round the numbers go.
US_ROWS: list[list[Any]] = [
    ["300008", "12/31/4712", "11/23/1987"],
    ["300009", "1/6/1969", "12/31/4712"],
]
HEADERS = ["PersonNumber", "EffectiveStartDate", "EffectiveEndDate"]
ATTRIBUTES = [
    Attr("PersonNumber", "VARCHAR", True),
    Attr("EffectiveStartDate", "DATE", True),
    Attr("EffectiveEndDate", "DATE", False),
]


def run(rows: list[list[Any]], headers: list[str] | None = None) -> Any:
    return transform("Worker", ATTRIBUTES, SheetData(headers or HEADERS, rows), [])


# ------------------------------------------------------------- reading it
@pytest.mark.parametrize(
    ("values", "expected"),
    [
        (["11/23/1987"], "month"),  # no 23rd month
        (["23/11/1987"], "day"),  # no 23rd month the other way round
        (["1/6/1969", "3/4/2024"], ""),  # both readings work: nothing is said
        (["12/31/4712", "1/6/1969"], "month"),  # one value settles the column
        (["23/11/1987", "11/23/1987"], "mixed"),  # the column contradicts itself
        ([date(1987, 11, 23)], ""),  # a real date has nothing to resolve
        (["", None, "not a date"], ""),
    ],
)
def test_a_column_says_which_number_is_the_month(values: list[Any], expected: str) -> None:
    assert date_order(values) == expected


def test_one_value_settles_the_whole_column() -> None:
    """The point of reading the column rather than the value: 1/6/1969 is
    unreadable on its own and unambiguous next to 12/31/4712."""
    assert format_value("1/6/1969", "DATE", "month") == ("1969-01-06", True)
    assert format_value("1/6/1969", "DATE", "day") == ("1969-06-01", True)
    # Nothing said: the day comes first, as it did for every date before this.
    assert format_value("1/6/1969", "DATE") == ("1969-06-01", True)


def test_a_date_that_says_what_it_means_is_read_that_way_regardless() -> None:
    for text in ("1987-11-23", "1987/11/23", "23-Nov-1987", "19871123"):
        assert format_value(text, "DATE", "month") == ("1987-11-23", True), text
    # A real date from the spreadsheet is already a date.
    assert format_value(datetime(1987, 11, 23, 9, 30), "DATE") == ("1987-11-23", True)


# ------------------------------------------------- what reaches the table
def test_a_us_workbook_converts_instead_of_landing_as_unreadable() -> None:
    """The reported case. Every one of these was NULL in the staging table,
    which is why a rule comparing the two dates flagged nothing at all."""
    result = run(US_ROWS)
    assert [row[1] for row in result.rows] == ["4712-12-31", "1969-01-06"]
    assert [row[2] for row in result.rows] == ["1987-11-23", "4712-12-31"]
    # And what reaches the database from that text is a real date, which is
    # the whole point: the column can be compared.
    assert customer_data.as_type(result.rows[0][1], "DATE") == (date(4712, 12, 31), True)
    assert customer_data.as_type(result.rows[0][2], "DATE") == (date(1987, 11, 23), True)
    # The first record's end date is before its start date, which is what the
    # analyst's rule was written to find and could not.
    assert result.rows[0][2] < result.rows[0][1]


def test_the_analyst_is_told_the_dates_were_read_month_first() -> None:
    """It changes what the data means, so it is not done silently."""
    notes = " ".join(run(US_ROWS).notes)
    assert "EffectiveStartDate were read month first" in notes
    assert "EffectiveEndDate were read month first" in notes


def test_a_day_first_workbook_is_still_read_day_first() -> None:
    """The default does not move: a European file that loaded correctly
    before this has to load the same way after it."""
    rows: list[list[Any]] = [["300008", "23/11/1987", "31/12/4712"]]
    result = run(rows)
    assert [result.rows[0][1], result.rows[0][2]] == ["1987-11-23", "4712-12-31"]
    assert not any("month first" in note for note in result.notes)


def test_a_column_that_settles_nothing_takes_the_rest_of_the_sheet() -> None:
    """A sheet is written to one convention, so a column of dates that work
    either way is read the way the file's other dates are."""
    rows: list[list[Any]] = [
        ["300008", "3/4/2024", "11/23/1987"],  # the end date settles the sheet
        ["300009", "5/6/2024", "1/2/1990"],
    ]
    result = run(rows)
    assert [row[1] for row in result.rows] == ["2024-03-04", "2024-05-06"]


def test_a_column_written_both_ways_is_reported_not_guessed() -> None:
    rows: list[list[Any]] = [["300008", "23/11/1987", ""], ["300009", "11/23/1987", ""]]
    result = run(rows)
    # Day first still reads; the other does not and keeps the text the
    # customer wrote, which is what the staging table files as unreadable so
    # the analyst sees the value rather than an empty cell.
    assert result.rows[0][1] == "1987-11-23"
    assert result.rows[1][1] == "11/23/1987"
    assert any("both ways round" in note for note in result.notes)
    assert any("could not be read as a date" in note for note in result.notes)
