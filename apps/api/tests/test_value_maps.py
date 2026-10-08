"""Mapping a legacy value to what Oracle takes, and the template and file."""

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
    first. A month-first date is not one of DATE_FORMATS - read as day 01 of
    month 15 it is no date at all - so it survives the step unchanged and is
    counted. Mapped to the date it means, the formatting that follows reads
    it, which it cannot do if the mapping comes after.
    """
    rows = [["1001", "01/15/2024", "HIRE_OLD"]]
    plain = transform.transform("Worker", ATTRS, sheet(rows), [])
    assert plain.rows[0][1] == "01/15/2024"
    assert any("could not be read as a date" in n for n in plain.notes)

    mapped = transform.transform(
        "Worker", ATTRS, sheet(rows), [], {("StartDate", "01/15/2024"): "2024-01-15"}
    )
    assert mapped.rows[0][1] == "2024-01-15"
    assert not any("could not be read as a date" in n for n in mapped.notes)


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
def test_the_template_lists_the_values_an_attribute_holds() -> None:
    data = sheet([["1001", "15/01/2024", "HIRE_OLD"], ["1002", "15/01/2024", "TERM_OLD"]])
    found = value_maps.distinct_values(data, ["StartDate", "ActionCode"])
    assert found == [("StartDate", ["15/01/2024"]), ("ActionCode", ["HIRE_OLD", "TERM_OLD"])]


def test_the_template_skips_blanks_and_attributes_with_no_column() -> None:
    data = sheet([["1001", "", "HIRE_OLD"], ["1002", None, "HIRE_OLD"]])
    found = dict(value_maps.distinct_values(data, ["StartDate", "ActionCode", "Nowhere"]))
    assert "StartDate" not in found, "an attribute whose values are all blank lists nothing"
    assert "Nowhere" not in found, "an attribute with no column has no values yet"
    assert found["ActionCode"] == ["HIRE_OLD"]


def test_the_template_carries_the_mappings_already_stored() -> None:
    """Downloading again returns the work already done, not a blank sheet."""
    data = sheet([["1001", "2024-01-15", "HIRE_OLD"], ["1002", "2024-01-16", "TERM_OLD"]])
    built = value_maps.template(
        "Worker", "Worker", data, ["ActionCode"], {("ActionCode", "HIRE_OLD"): "HIRE"}
    )
    rows = _read(built)
    assert rows[0] == list(value_maps.HEADERS)
    assert ["Worker", "Worker", "ActionCode", "HIRE_OLD", "HIRE"] in rows
    assert ["Worker", "Worker", "ActionCode", "TERM_OLD", ""] in rows


def test_an_attribute_past_the_cap_says_so() -> None:
    many = [
        [str(n), "2024-01-15", f"CODE{n:05d}"] for n in range(value_maps.MAX_PER_ATTRIBUTE + 25)
    ]
    rows = _read(value_maps.template("Worker", "Worker", sheet(many), ["ActionCode"], {}))
    body = [r for r in rows[1:] if r[3]]
    assert len(body) == value_maps.MAX_PER_ATTRIBUTE
    assert any("25 more values were left out" in str(r[4]) for r in rows)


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
