"""Mapping a legacy value to what Oracle takes, and the template and file."""

from datetime import datetime
from typing import Any

import pytest

from charlie.services import transform, value_maps
from charlie.services.workbook import SheetData

ATTRS = [
    transform.Attr(name="PersonNumber", data_type="VARCHAR", required=True),
    transform.Attr(name="StartDate", data_type="DATE", required=False),
    transform.Attr(name="ActionCode", data_type="VARCHAR", required=False),
]


def sheet(rows: list[list[Any]]) -> SheetData:
    return SheetData(headers=["PersonNumber", "StartDate", "ActionCode"], rows=rows)


# ----------------------------------------------------------------- the lookup
def test_a_mapped_date_is_then_read_as_a_date() -> None:
    """The case the step reports as unreadable, and why mapping has to come
    first.

    A two-digit year is no date to any format here, so it survives the step
    unchanged and is counted. Mapped to the date it means, the formatting that
    follows reads it - which it cannot do if the mapping comes after.

    This case used to be `01/15/2024`, which is read for itself now: a
    column whose dates are month first is worked out from the column rather
    than having to be mapped value by value (`tests/test_date_order.py`).
    """
    rows = [["1001", "15-JAN-24", "HIRE_OLD"]]
    plain = transform.transform("Worker", ATTRS, sheet(rows), [])
    assert plain.rows[0][1] == "15-JAN-24"
    assert any("could not be read as a date" in n for n in plain.notes)

    mapped = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("StartDate", "15-JAN-24"): "2024-01-15"}
    )
    assert mapped.rows[0][1] == "2024/01/15"
    assert not any("could not be read as a date" in n for n in mapped.notes)


def test_a_mapping_is_found_by_the_date_the_cell_shows() -> None:
    """A date cell is keyed on the date, not on a midnight nobody typed.

    Excel gives a date and a date with a time the same cell type, so a cell
    showing 15/01/2024 reaches the loader as that day at midnight. Spelled
    "2024-01-15 00:00:00" it matched no mapping anybody would write. The key
    is the one spelling a date has anywhere here, which is the one the
    console writes.
    """
    rows: list[list[Any]] = [["1001", datetime(2024, 1, 15), "HIRE_OLD"]]
    out = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("StartDate", "2024/01/15"): "2024-06-30"}
    )
    assert out.rows[0][1] == "2024/06/30"


def test_a_cell_with_a_time_in_it_is_keyed_on_the_day_as_well() -> None:
    """One key for every date cell, whether or not Excel put a time beside
    it: the file is written against the date the console shows, and that is
    the date whichever of the two the cell turns out to be."""
    rows: list[list[Any]] = [["1001", "2024-01-15", datetime(2024, 1, 15, 9, 30)]]
    out = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("ActionCode", "2024/01/15"): "HIRE"}
    )
    assert out.rows[0][2] == "HIRE"


def test_an_unmapped_value_loads_unchanged() -> None:
    """A half-filled sheet must not destroy data."""
    rows = [["1001", "2024-01-15", "HIRE_OLD"], ["1002", "2024-01-16", "REHIRE_OLD"]]
    out = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("ActionCode", "HIRE_OLD"): "HIRE"}
    )
    assert [r[2] for r in out.rows] == ["HIRE", "REHIRE_OLD"]


def test_matching_is_exact_and_keeps_case() -> None:
    """HDL codes are case-sensitive: `hire` is not `HIRE`."""
    rows = [["1001", "2024-01-15", "hire_old"]]
    out = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("ActionCode", "HIRE_OLD"): "HIRE"}
    )
    assert out.rows[0][2] == "hire_old"


def test_surrounding_spaces_do_not_hide_a_mapping() -> None:
    rows = [["1001", "2024-01-15", "  HIRE_OLD  "]]
    out = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("ActionCode", "HIRE_OLD"): "HIRE"}
    )
    assert out.rows[0][2] == "HIRE"


# --------------------------------------------------------------- the template
def test_the_template_is_a_row_per_attribute_with_the_names_filled_in() -> None:
    """The names are what an uploaded file is matched by, so they are given.
    The values are the analyst's to write."""
    rows = _read(value_maps.template("Worker", "PersonName", ["LastName", "StartDate"]))
    assert rows[0] == list(value_maps.HEADERS)
    assert rows[1:] == [
        ["Worker", "PersonName", "LastName", "", ""],
        ["Worker", "PersonName", "StartDate", "", ""],
    ]


def test_the_template_needs_nothing_but_the_catalog() -> None:
    """So it can be taken before the Customer Data workbook is uploaded."""
    assert _read(value_maps.template("Worker", "PersonName", []))[1:] == []


# ------------------------------------------------------------------ the file
def filled(rows: list[list[Any]]) -> SheetData:
    return SheetData(headers=list(value_maps.HEADERS), rows=rows)


def test_a_file_missing_a_column_is_refused() -> None:
    data = SheetData(headers=["BO Name", "Component", "Attribute"], rows=[])
    with pytest.raises(value_maps.FileError) as caught:
        value_maps.parse(data)
    assert "Legacy Value" in str(caught.value) and "Transformed Value" in str(caught.value)


def test_headers_are_matched_however_they_are_spelled() -> None:
    data = SheetData(
        headers=["bo_name", "COMPONENT", "Attribute", "legacyvalue", "Transformed Value"],
        rows=[["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE"]],
    )
    assert value_maps.parse(data).stored == 1


def test_a_row_with_nothing_to_map_to_is_skipped_not_stored() -> None:
    data = filled(
        [
            ["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE"],
            ["Worker", "Worker", "ActionCode", "TERM_OLD", ""],
        ]
    )
    parsed = value_maps.parse(data)
    assert parsed.stored == 1
    assert parsed.skipped == 1


def test_the_last_row_wins_and_the_duplicate_is_counted() -> None:
    data = filled(
        [
            ["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE"],
            ["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE2"],
        ]
    )
    parsed = value_maps.parse(data)
    assert parsed.duplicates == 1
    assert parsed.rows[("Worker", "Worker")][("ActionCode", "HIRE_OLD")] == "HIRE2"


def test_a_long_name_cell_is_cut_to_what_the_column_holds() -> None:
    """A cell too long for its column used to answer with a 500.

    bo_name, component_name and attribute_name are varchar(120), and the file
    was cut to 240 for all five columns. PostgreSQL refuses the insert, so a
    pasted note in the Attribute column took the upload down; SQLite, which
    these tests run on by default, would have stored it happily. Cut to the
    column instead - a name that long is no name the catalog holds, so it maps
    nothing either way, and it no longer takes the request with it.
    """
    long = "A" * 300
    data = filled([[long, long, long, "HIRE_OLD", "HIRE"]])
    parsed = value_maps.parse(data)
    bo, component = next(iter(parsed.rows))
    attribute, _ = next(iter(parsed.rows[(bo, component)]))
    assert len(bo) == len(component) == len(attribute) == value_maps.NAME_LIMIT
    # The value columns are twice as wide, and keep being read that way.
    wide = filled([["Worker", "Worker", "ActionCode", "B" * 300, "C" * 300]])
    values = value_maps.parse(wide).rows[("Worker", "Worker")]
    (_, legacy), mapped = next(iter(values.items()))
    assert len(legacy) == len(mapped) == value_maps.VALUE_LIMIT


def test_a_file_covering_several_components_names_them_all() -> None:
    data = filled(
        [
            ["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE"],
            ["Worker", "Assignment", "ActionCode", "X", "Y"],
        ]
    )
    assert value_maps.parse(data).components == ["Assignment", "Worker"]


def _read(data: bytes) -> list[list[Any]]:
    import io

    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    out = book[value_maps.SHEET]
    return [["" if c is None else c for c in row] for row in out.iter_rows(values_only=True)]
