"""The business-object .dat: order, layout, escaping, checksum."""

import hashlib

import pytest
from fastapi import HTTPException

from charlie.services.dat import Part, build, ordered
from charlie.services.transform import Attr, DatShape, dat_shape, transform
from charlie.services.workbook import SheetData


def part(cid: int, name: str, parent: int | None = None, position: int = 0, rows: int = 1) -> Part:
    return Part(
        cid, name, parent, position, ["Id", "Name"], [[f"{cid}-{i}", name] for i in range(rows)]
    )


def names(parts: list[Part]) -> list[str]:
    return [p.name for p in parts]


def test_parents_come_before_children_whatever_their_position() -> None:
    parts = [
        part(3, "Assignment", parent=2, position=0),
        part(2, "Work Relationship", parent=1, position=5),
        part(1, "Worker", position=9),
    ]
    assert names(ordered(parts)) == ["Worker", "Work Relationship", "Assignment"]


def test_siblings_follow_their_position() -> None:
    parts = [part(1, "Worker"), part(3, "Email", 1, 2), part(2, "PersonName", 1, 1)]
    assert names(ordered(parts)) == ["Worker", "PersonName", "Email"]


def test_a_parent_outside_the_file_does_not_break_ordering() -> None:
    parts = [part(5, "Email", parent=99, position=2), part(4, "PersonName", parent=99, position=1)]
    assert names(ordered(parts)) == ["PersonName", "Email"]


def test_one_blank_line_between_components() -> None:
    built = build([part(1, "Worker", rows=1), part(2, "PersonName", 1, rows=2)])
    assert built.text == (
        "METADATA|Worker|Id|Name\n"
        "MERGE|Worker|1-0|Worker\n"
        "\n"
        "METADATA|PersonName|Id|Name\n"
        "MERGE|PersonName|2-0|PersonName\n"
        "MERGE|PersonName|2-1|PersonName\n"
    )
    assert built.records == 3
    assert names(built.order) == ["Worker", "PersonName"]


def test_values_are_escaped_like_the_preview() -> None:
    odd = Part(1, "PersonName", None, 0, ["LastName"], [["O|Brien\\x\nJr"]])
    assert build([odd]).text.splitlines()[1] == "MERGE|PersonName|O\\|Brien\\\\x Jr"


def test_every_data_line_carries_the_entity() -> None:
    """Oracle reads the block by position: METADATA|<entity>|<attrs> and
    <action>|<entity>|<values>, "the MERGE line uses the same pattern with
    MERGE in place of METADATA". Without the entity every data line is one
    field short of the header it belongs to."""
    lines = build([part(1, "Worker", rows=2)]).text.splitlines()
    header, *data = [line for line in lines if line]

    assert header.split("|")[:2] == ["METADATA", "Worker"]
    for line in data:
        assert line.split("|")[:2] == ["MERGE", "Worker"], line
        assert len(line.split("|")) == len(header.split("|"))


def test_a_component_with_no_rows_keeps_its_metadata() -> None:
    built = build([part(1, "Worker", rows=0)])
    assert built.text == "METADATA|Worker|Id|Name\n"
    assert built.records == 0


def test_the_checksum_is_of_the_stored_bytes() -> None:
    built = build([part(1, "Worker", rows=2)])
    assert built.data == built.text.encode("utf-8")
    assert built.sha256 == hashlib.sha256(built.data).hexdigest()


def test_a_catalog_cycle_keeps_every_component() -> None:
    parts = [part(1, "A", parent=2, position=1), part(2, "B", parent=1, position=0)]
    assert sorted(names(ordered(parts))) == ["A", "B"]


# ------------------------------------------------- the entity and the action
# METADATA|<entity>|<attrs…> and <action>|<values…>: the two fields of an HDL
# block that are not attributes. Both come from reserved source-key entries.
def test_the_shape_defaults_to_the_component_and_merge() -> None:
    shape = dat_shape("Worker", [])
    assert (shape.entity, shape.action) == ("Worker", "MERGE")


def test_the_metadata_entry_sets_the_action() -> None:
    assert dat_shape("Worker", [{"key": "METADATA", "value": "DELETE"}]).action == "DELETE"


def test_the_metadata_entry_keeps_resolving_the_merge_token() -> None:
    """Workspaces mapped {METADATA} = {MERGE} before it did anything."""
    assert dat_shape("Worker", [{"key": "METADATA", "value": "{MERGE}"}]).action == "MERGE"


def test_the_component_entry_sets_the_entity() -> None:
    keys = [{"key": "Worker", "value": "ContingentWorker"}]
    assert dat_shape("Worker", keys).entity == "ContingentWorker"


def test_a_blank_value_falls_back_to_the_default() -> None:
    keys = [{"key": "METADATA", "value": "  "}, {"key": "Worker", "value": ""}]
    shape = dat_shape("Worker", keys)
    assert (shape.entity, shape.action) == ("Worker", "MERGE")


def test_a_delimiter_in_either_value_is_refused() -> None:
    for keys in ([{"key": "METADATA", "value": "MERGE|X"}], [{"key": "Worker", "value": "A|B"}]):
        with pytest.raises(HTTPException) as err:
            dat_shape("Worker", keys)
        assert err.value.status_code == 400


def test_the_block_uses_the_chosen_entity_and_action() -> None:
    chosen = DatShape(entity="ContingentWorker", action="DELETE")
    built = build([Part(1, "Worker", None, 0, ["Id"], [["1"], ["2"]], chosen)])
    assert (
        built.text
        == "METADATA|ContingentWorker|Id\nDELETE|ContingentWorker|1\nDELETE|ContingentWorker|2\n"
    )


def test_the_entity_entry_does_not_fill_an_attribute_of_the_same_name() -> None:
    """Department the entity is not Department the attribute."""
    attrs = [Attr("Department", "VARCHAR", False), Attr("Name", "VARCHAR", False)]
    sheet = SheetData(headers=["Department", "Name"], rows=[["Sales", "HQ"]])
    keys = [{"key": "Department", "value": "DeptTree"}]
    assert transform("Department", attrs, sheet, keys).rows == [["Sales", "HQ"]]


# ------------------------------------------------- source keys fill each other
# A source key is a template over the row, and the row is not only the sheet:
# the point of SourceSystemOwner and SourceSystemId is that the second is
# built from the first. So what the source keys fill is part of what they can
# read.

KEYED = [
    Attr("PersonNumber", "VARCHAR", True),
    Attr("SourceSystemOwner", "VARCHAR", False),
    Attr("SourceSystemId", "VARCHAR", False),
]
ONE_ROW = SheetData(headers=["Person Number"], rows=[["100023"]])


def filled(keys: list[dict[str, str]], sheet: SheetData = ONE_ROW) -> dict[str, str]:
    result = transform("PersonName", KEYED, sheet, keys)
    return dict(zip(result.headers, result.rows[0], strict=True))


def test_a_source_key_reads_what_another_source_key_filled() -> None:
    row = filled(
        [
            {"key": "SourceSystemOwner", "value": "LEGACY"},
            {"key": "SourceSystemId", "value": "{SourceSystemOwner}_{PersonNumber}"},
        ]
    )
    assert row["SourceSystemId"] == "LEGACY_100023"


def test_the_order_they_were_written_in_does_not_matter() -> None:
    """The editor appends the one just edited, so the list's order is the
    order somebody happened to type in."""
    row = filled(
        [
            {"key": "SourceSystemId", "value": "{SourceSystemOwner}-X"},
            {"key": "SourceSystemOwner", "value": "LEGACY"},
        ]
    )
    assert row["SourceSystemOwner"] == "LEGACY" and row["SourceSystemId"] == "LEGACY-X"


def test_an_attribute_with_a_column_and_a_template_is_one_value_everywhere() -> None:
    """`{PersonNumber}` in PersonNumber's own template is the value that came
    in on the sheet - that is how a key is prefixed - but every other
    reference reads the prefixed one. A .dat carrying P100023 whose id says
    100023 is a key that identifies nothing."""
    row = filled(
        [
            {"key": "PersonNumber", "value": "P{PersonNumber}"},
            {"key": "SourceSystemId", "value": "{PersonNumber}"},
        ]
    )
    assert row["PersonNumber"] == "P100023" and row["SourceSystemId"] == "P100023"


def test_source_keys_built_from_each_other_fill_blank_and_say_so() -> None:
    result = transform(
        "PersonName",
        KEYED,
        ONE_ROW,
        [
            {"key": "SourceSystemOwner", "value": "{SourceSystemId}"},
            {"key": "SourceSystemId", "value": "{SourceSystemOwner}"},
        ],
    )
    assert result.rows[0][1:] == ["", ""]
    assert any("built from each other" in note for note in result.notes)


def test_a_token_that_names_nothing_says_so_instead_of_filling_blank() -> None:
    """The one way a source key goes wrong without a word: a misspelt
    attribute resolves empty and the .dat looks finished."""
    result = transform(
        "PersonName", KEYED, ONE_ROW, [{"key": "SourceSystemId", "value": "{PersonNmber}_X"}]
    )
    assert result.rows[0][2] == "_X"
    assert any("{PersonNmber}" in note and "fills as blank" in note for note in result.notes)


def test_the_iterator_and_the_component_are_not_mistaken_for_attributes() -> None:
    sheet = SheetData(headers=["Person Number"], rows=[["100023"], ["100024"]])
    result = transform(
        "PersonName", KEYED, sheet, [{"key": "SourceSystemId", "value": "{PersonName}{Iterator}"}]
    )
    assert [r[2] for r in result.rows] == ["PersonName1", "PersonName2"]
    assert not result.notes
