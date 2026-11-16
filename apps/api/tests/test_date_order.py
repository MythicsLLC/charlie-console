"""Which way round a column's dates are written, and the rule that depends
on the answer.

A customer's workbook carries dates in whatever its author used, and two
numbers before a year do not say which is the month. Until now anything that
was not day first failed to convert, the typed column was left NULL, and the
text was kept aside as unreadable - so a rule guarding on `IS NOT NULL` found
nothing to flag and the run passed. That silence is what these are about.
"""

from datetime import UTC, date, datetime
from typing import Any

import pytest

from charlie.services import customer_data
from charlie.services.transform import (
    Attr,
    SheetData,
    date_order,
    format_value,
    hdl_date,
    transform,
)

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
    assert format_value("1/6/1969", "DATE", "month") == ("1969/01/06", True)
    assert format_value("1/6/1969", "DATE", "day") == ("1969/06/01", True)
    # Nothing said: the day comes first, as it did for every date before this.
    assert format_value("1/6/1969", "DATE") == ("1969/06/01", True)


def test_a_date_that_says_what_it_means_is_read_that_way_regardless() -> None:
    for text in ("1987-11-23", "1987/11/23", "23-Nov-1987", "19871123"):
        assert format_value(text, "DATE", "month") == ("1987/11/23", True), text
    # A real date from the spreadsheet is already a date.
    assert format_value(datetime(1987, 11, 23, 9, 30), "DATE") == ("1987/11/23", True)


# ------------------------------------------------- what reaches the table
def test_a_us_workbook_converts_instead_of_landing_as_unreadable() -> None:
    """The reported case. Every one of these was NULL in the staging table,
    which is why a rule comparing the two dates flagged nothing at all."""
    result = run(US_ROWS)
    assert [row[1] for row in result.rows] == ["4712/12/31", "1969/01/06"]
    assert [row[2] for row in result.rows] == ["1987/11/23", "4712/12/31"]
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
    assert [result.rows[0][1], result.rows[0][2]] == ["1987/11/23", "4712/12/31"]
    assert not any("month first" in note for note in result.notes)


def test_a_column_that_settles_nothing_takes_the_rest_of_the_sheet() -> None:
    """A sheet is written to one convention, so a column of dates that work
    either way is read the way the file's other dates are."""
    rows: list[list[Any]] = [
        ["300008", "3/4/2024", "11/23/1987"],  # the end date settles the sheet
        ["300009", "5/6/2024", "1/2/1990"],
    ]
    result = run(rows)
    assert [row[1] for row in result.rows] == ["2024/03/04", "2024/05/06"]


def test_a_column_written_both_ways_is_reported_not_guessed() -> None:
    rows: list[list[Any]] = [["300008", "23/11/1987", ""], ["300009", "11/23/1987", ""]]
    result = run(rows)
    # Day first still reads; the other does not and keeps the text the
    # customer wrote, which is what the staging table files as unreadable so
    # the analyst sees the value rather than an empty cell.
    assert result.rows[0][1] == "1987/11/23"
    assert result.rows[1][1] == "11/23/1987"
    assert any("both ways round" in note for note in result.notes)
    assert any("could not be read as a date" in note for note in result.notes)


# ------------------------------------------------- the format, asked for
"""Reading the column works for a file that settles the question itself.
For one where every value reads both ways there is nothing to read, and the
console picked day first and said nothing - so a US workbook loaded with its
months and days swapped. These are the answer being given instead."""

AMBIGUOUS: list[list[Any]] = [
    ["300008", "3/4/2024", "5/6/2024"],
    ["300009", "1/2/2024", "7/8/2024"],
]


def told(rows: list[list[Any]], date_format: str) -> Any:
    return transform("Worker", ATTRIBUTES, SheetData(HEADERS, rows), [], None, date_format)


def test_a_stated_format_is_read_as_given_where_nothing_settles_it() -> None:
    """The whole point: every one of these reads both ways, so the file says
    nothing and only the analyst can."""
    assert [r[1] for r in told(AMBIGUOUS, "MM/DD/YYYY").rows] == ["2024/03/04", "2024/01/02"]
    assert [r[1] for r in told(AMBIGUOUS, "DD/MM/YYYY").rows] == ["2024/04/03", "2024/02/01"]


def test_a_stated_format_beats_what_the_column_would_have_said() -> None:
    """A column of US dates read as month first on its own. Told day first,
    the ones that cannot be read that way are handed back as the customer
    wrote them rather than read the other way round - which is what being
    asked is for."""
    result = told(US_ROWS, "DD/MM/YYYY")
    # 12/31/4712 is no 31st month: unreadable, and kept as its own text.
    assert result.rows[0][1] == "12/31/4712"
    # And the one that does read that way is read that way.
    assert told([["300009", "23/11/1987", ""]], "DD/MM/YYYY").rows[0][1] == "1987/11/23"


def test_every_date_reaches_the_table_in_one_shape() -> None:
    """Whatever shape it was written in, one shape is written out: the
    YYYY/MM/DD that HDL takes."""
    rows: list[list[Any]] = [["300008", "31-Dec-2024", "1-January-2025"]]
    result = transform("Worker", ATTRIBUTES, SheetData(HEADERS, rows), [], None, "DD-MON-YYYY")
    assert [result.rows[0][1], result.rows[0][2]] == ["2024/12/31", "2025/01/01"]


@pytest.mark.parametrize(
    ("written", "stated"),
    [
        ("31/12/2024", "DD/MM/YYYY"),
        ("31-12-2024", "DD-MM-YYYY"),
        ("31.12.2024", "DD.MM.YYYY"),
        ("31122024", "DDMMYYYY"),
        ("12/31/2024", "MM/DD/YYYY"),
        ("12-31-2024", "MM-DD-YYYY"),
        ("12.31.2024", "MM.DD.YYYY"),
        ("12312024", "MMDDYYYY"),
        ("2024-12-31", "YYYY-MM-DD"),
        ("2024/12/31", "YYYY/MM/DD"),
        ("2024.12.31", "YYYY.MM.DD"),
        ("20241231", "YYYYMMDD"),
        ("31-Dec-2024", "DD-MON-YYYY"),
        ("31/Dec/2024", "DD/MON/YYYY"),
        ("31 Dec 2024", "DD MON YYYY"),
        ("Dec-31-2024", "MON-DD-YYYY"),
        ("Dec 31, 2024", "MON DD, YYYY"),
    ],
)
def test_the_dropdown_offers_every_separator_and_each_one_reads(written: str, stated: str) -> None:
    """A separator is not a convention, but an analyst looking for the way
    their customer writes a date has to find it spelt that way or conclude
    the console cannot read the file. Every entry the dropdown offers reads
    the date it is named after."""
    assert told([["300008", written, ""]], stated).rows[0][1] == "2024/12/31"


def test_a_stated_separator_is_part_of_what_was_stated() -> None:
    """Told dashes, a file written with slashes is reported rather than read
    anyway: the answer given was about the whole shape, separator included,
    and a file that does not match it is one nobody has described yet."""
    result = told([["300008", "31/12/2024", ""]], "DD-MM-YYYY")
    assert result.rows[0][1] == "31/12/2024"
    assert any("1 value" in note and "EffectiveStartDate" in note for note in result.notes)
    # Which leaves a workbook whose columns disagree on a separator to the
    # answer it has always had: say nothing, and every separator is tried.
    assert told([["300008", "31/12/2024", ""]], "").rows[0][1] == "2024/12/31"
    assert told([["300008", "31-12-2024", ""]], "").rows[0][1] == "2024/12/31"


def test_the_analyst_is_told_which_format_was_used() -> None:
    assert "read as MM/DD/YYYY" in " ".join(told(AMBIGUOUS, "MM/DD/YYYY").notes)
    # And nothing is guessed on top of it.
    assert not any("month first" in note for note in told(AMBIGUOUS, "MM/DD/YYYY").notes)


def test_saying_nothing_leaves_every_file_reading_as_it_did() -> None:
    assert [r[1] for r in told(AMBIGUOUS, "").rows] == ["2024/04/03", "2024/02/01"]
    assert [r[1] for r in run(US_ROWS).rows] == ["4712/12/31", "1969/01/06"]


# ------------------------------------- a date cell, for a column that is not DATE
# Excel has one cell type for a date and a date with a time, and openpyxl
# hands back a `datetime` for both: a cell showing 15/01/2024 arrives as that
# day at midnight exactly. The loader used to write that out as
# "2024-01-15 00:00:00" for every attribute that had not declared itself a
# DATE - a varchar one, an untyped one, and any source key built from one -
# inventing a time of day nobody typed and loading it into Fusion.
PLAIN = [
    Attr("PersonNumber", "VARCHAR", True),
    # Typed as text although it holds dates, which is the case this is about:
    # a DATE attribute already read the time back off.
    Attr("HireDate", "VARCHAR", False),
    Attr("LastUpdated", "VARCHAR", False),
]
PLAIN_HEADERS = ["PersonNumber", "HireDate", "LastUpdated"]


def plain(rows: list[list[Any]], keys: list[dict[str, str]] | None = None) -> Any:
    return transform("Worker", PLAIN, SheetData(PLAIN_HEADERS, rows), keys or [])


def test_a_date_cell_is_written_as_a_date_whatever_the_attribute_is_typed() -> None:
    rows: list[list[Any]] = [["300008", datetime(2024, 1, 15), datetime(2024, 1, 15, 9, 30)]]
    row = plain(rows).rows[0]
    assert row[1] == "2024/01/15"
    # A time of day that really is in the sheet stays on it: the cell said it.
    assert row[2] == "2024-01-15 09:30:00"


def test_a_source_key_built_from_a_date_carries_the_date_alone() -> None:
    """Where it did the most damage: the key is the row's identity in Fusion,
    so a midnight glued into it is a different worker every time the console
    changed its mind about writing one."""
    keys = [{"key": "SourceSystemId", "value": "{PersonNumber}_{HireDate}"}]
    result = transform(
        "Worker",
        [*PLAIN, Attr("SourceSystemId", "VARCHAR", False)],
        SheetData(PLAIN_HEADERS, [["300008", datetime(2024, 1, 15), None]]),
        keys,
    )
    built = dict(zip(result.headers, result.rows[0], strict=True))
    assert built["SourceSystemId"] == "300008_2024/01/15"


def test_a_real_workbook_loses_no_time_that_was_in_it() -> None:
    """The whole way in: openpyxl is what turns a date cell into a datetime,
    so the sheet is written and read rather than described."""
    import io

    from openpyxl import Workbook

    from charlie.services.workbook import read_shapes, read_sheet

    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.title = "Worker"
    sheet.append(PLAIN_HEADERS)
    sheet.append(["300008", date(2024, 1, 15), datetime(2024, 1, 15, 9, 30)])
    buf = io.BytesIO()
    book.save(buf)
    data = buf.getvalue()

    content = read_sheet(data, read_shapes(data)[0].name)
    # What openpyxl gives back, which is the reason any of this is needed.
    assert content.rows[0][1] == datetime(2024, 1, 15, 0, 0)
    row = transform("Worker", PLAIN, SheetData(content.headers, content.rows), []).rows[0]
    assert [row[1], row[2]] == ["2024/01/15", "2024-01-15 09:30:00"]


# ------------------------------------------------- the shape HDL takes
def test_a_date_is_written_the_way_hdl_takes_it() -> None:
    """YYYY/MM/DD, whatever the customer's file was written in.

    The one spelling a date has anywhere here: in the .dat, in a source key
    built from one, and in the key a transformation file is matched by.
    """
    assert format_value(date(2024, 1, 15), "DATE") == ("2024/01/15", True)
    assert format_value("15/01/2024", "DATE") == ("2024/01/15", True)
    assert format_value("31-Dec-2024", "DATE") == ("2024/12/31", True)
    assert hdl_date(date(2024, 1, 15)) == "2024/01/15"
    # Oracle's end-of-time sentinel, and a year Python's %Y pads differently
    # from one platform to the next: both are written out the same way here.
    assert hdl_date(date(4712, 12, 31)) == "4712/12/31"
    assert hdl_date(date(999, 1, 2)) == "0999/01/02"


def test_a_timestamp_attribute_is_written_as_a_day_with_no_time_on_it() -> None:
    """The same spelling a date gets, and nothing after it.

    A TIMESTAMP attribute's cell is a date like any other, and the midnight
    Excel hands back with one is not an instant anybody typed - so writing
    the time out put one into a field a date was asked for. Whatever the
    value arrives as, only the day is written.
    """
    assert format_value(datetime(2024, 1, 15, 9, 30), "TIMESTAMP") == ("2024/01/15", True)
    assert format_value(datetime(2024, 1, 15), "TIMESTAMP") == ("2024/01/15", True)
    assert format_value(date(2024, 1, 15), "TIMESTAMP") == ("2024/01/15", True)
    assert format_value("2024-01-15 09:30", "TIMESTAMP") == ("2024/01/15", True)
    # Including a zone, which says nothing more about which day it is.
    assert format_value(datetime(2024, 1, 15, 9, 30, tzinfo=UTC), "TIMESTAMP") == (
        "2024/01/15",
        True,
    )
    # What this console wrote itself, back through a customer's sheet.
    assert format_value("2024/01/15 09:30:00", "TIMESTAMP") == ("2024/01/15", True)
    assert format_value("2024/01/15", "TIMESTAMP") == ("2024/01/15", True)
    # Still unreadable rather than guessed at, and kept as the text it is.
    assert format_value("half nine", "TIMESTAMP") == ("half nine", False)
    # A TIME attribute is the one that asked for a time, and still has it.
    assert format_value(datetime(2024, 1, 15, 9, 30), "TIME") == ("09:30:00", True)
    # And an untyped column is untouched by this: a cell carrying a time is
    # still written with it, which is what the cell itself said.
    assert format_value(datetime(2024, 1, 15, 9, 30), "VARCHAR") == (
        "2024-01-15 09:30:00",
        True,
    )


def test_what_was_written_is_read_back_to_stage_it() -> None:
    """The writer and the reader are a pair: what `format_value` puts in the
    file is what `as_type` has to turn into the table's `date` column, or the
    column goes NULL and the row is reported as unreadable."""
    written, _ = format_value("15/01/2024", "DATE")
    assert customer_data.as_type(written, "DATE") == (date(2024, 1, 15), True)
    # And what it wrote before this, which is still in the staged rows and
    # stored workbooks of every transform run until then.
    assert customer_data.as_type("2024-01-15", "DATE") == (date(2024, 1, 15), True)
    # Anything else is kept aside as the text it is, not staged as a NULL.
    assert customer_data.as_type("15/01/2024", "DATE") == (None, False)
    assert customer_data.as_type("not a date", "DATE") == (None, False)

    # And the same pair for a timestamp attribute, which now holds a day: it
    # reads back as that day at midnight, which is what was written.
    written, _ = format_value(datetime(2024, 1, 15, 9, 30), "TIMESTAMP")
    assert written == "2024/01/15"
    assert customer_data.as_type(written, "TIMESTAMP") == (datetime(2024, 1, 15), True)
    # Rows staged before carry a time, and are read as they stand rather than
    # cut down to a day the column never held.
    assert customer_data.as_type("2024-01-15 09:30:00", "TIMESTAMP") == (
        datetime(2024, 1, 15, 9, 30),
        True,
    )
    assert customer_data.as_type("half nine", "TIMESTAMP") == (None, False)
