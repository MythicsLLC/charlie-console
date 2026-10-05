"""The business-object .dat: order, layout, escaping, checksum."""

import hashlib

from charlie.services.dat import Part, build, ordered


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
        "MERGE|1-0|Worker\n"
        "\n"
        "METADATA|PersonName|Id|Name\n"
        "MERGE|2-0|PersonName\n"
        "MERGE|2-1|PersonName\n"
    )
    assert built.records == 3
    assert names(built.order) == ["Worker", "PersonName"]


def test_values_are_escaped_like_the_preview() -> None:
    odd = Part(1, "PersonName", None, 0, ["LastName"], [["O|Brien\\x\nJr"]])
    assert build([odd]).text.splitlines()[1] == "MERGE|O\\|Brien\\\\x Jr"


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
