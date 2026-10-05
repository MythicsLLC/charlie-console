"""Customer data landed in `customer_data_rows`: the banks, the slots, the
worker that fills them, and reading them back for a validation run."""

from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    CustomerWorkbook,
    Workspace,
)
from charlie.models.base import utcnow
from charlie.models.customer_data import RAW, customer_data_rows
from charlie.services import (
    banks,
    customer_data,
    rule_schema,
    sandbox,
    transform,
    workbook,
)


def _component_named(db: Session, name: str) -> CatalogComponent:
    component = db.scalars(select(CatalogComponent).where(CatalogComponent.name == name)).first()
    assert component is not None, f"seed has no component {name}"
    return component


def test_every_fusion_type_has_a_bank() -> None:
    assert set(banks.BANKS) == {
        "VARCHAR",
        "TEXT",
        "CLOB",
        "NUMBER",
        "DATE",
        "TIMESTAMP",
        "TIME",
        "FLAG",
        "BLOB",
    }


def test_slots_are_one_based_and_named_after_the_bank() -> None:
    assert banks.BANKS["VARCHAR"].slot(1) == "attribute1"
    assert banks.BANKS["DATE"].slot(2) == "attribute_date2"
    assert banks.BANKS["VARCHAR"].names()[-1] == "attribute500"


def test_the_varchar_bank_is_as_wide_as_a_workbook_may_be() -> None:
    # A tab that passes upload validation can always land.
    assert banks.BANKS["VARCHAR"].count == workbook.MAX_COLUMNS


def test_the_table_has_a_column_for_every_slot_in_every_bank() -> None:
    from charlie.models.customer_data import customer_data_rows

    present = set(customer_data_rows.c.keys())
    for bank in banks.BANKS.values():
        missing = [n for n in bank.names() if n not in present]
        assert not missing, f"{bank.prefix}: {missing[:3]}"


def test_bank_columns_carry_their_fusion_type() -> None:
    import sqlalchemy as sa

    from charlie.models.customer_data import customer_data_rows

    c = customer_data_rows.c
    assert isinstance(c.attribute1.type, sa.String)
    assert c.attribute1.type.length == banks.VARCHAR_LIMIT
    assert isinstance(c.attribute_number1.type, sa.Numeric)
    assert isinstance(c.attribute_date1.type, sa.Date)
    assert isinstance(c.attribute_timestamp1.type, sa.DateTime)
    assert c.attribute_timestamp1.type.timezone is True
    assert isinstance(c.attribute_time1.type, sa.Time)
    assert isinstance(c.attribute_clob1.type, sa.Text)
    assert isinstance(c.attribute_blob1.type, sa.LargeBinary)
    assert c.attribute_flag1.type.length == 1


def test_a_row_round_trips_every_fusion_type(app_db: Session, seeded: None) -> None:
    """Storage keeps the type, not a stringified copy of it: a 12-decimal rate
    is not rounded, a flag stays Y, and a timestamp keeps its time."""
    workspace = app_db.scalars(select(Workspace)).first()
    assert workspace is not None
    component = app_db.scalars(select(CatalogComponent)).first()
    assert component is not None
    book = CustomerWorkbook(
        workspace_id=workspace.id,
        business_object_id=component.business_object_id,
        file_name="w.xlsx",
        file_key="k",
        size=1,
        sha256="s",
        sheets=[],
    )
    app_db.add(book)
    app_db.flush()

    rate = Decimal("1.234567890123")
    app_db.execute(
        insert(customer_data_rows).values(
            workspace_id=workspace.id,
            component_id=component.id,
            workbook_id=book.id,
            sheet_name="PersonName",
            record_no=1,
            stage=RAW,
            loaded_at=utcnow(),
            attribute1="Smith",
            attribute_number1=rate,
            attribute_date1=date(2024, 1, 31),
            attribute_timestamp1=datetime(2024, 1, 31, 9, 30, tzinfo=UTC),
            attribute_time1=time(9, 30),
            attribute_flag1="Y",
            attribute_clob1="a long note",
            attribute_text1="a description",
            attribute_blob1=bytes([0, 1]),
        )
    )
    app_db.commit()

    row = app_db.execute(select(customer_data_rows)).one()
    assert row.attribute1 == "Smith"
    assert Decimal(str(row.attribute_number1)) == rate  # not rounded to 2 places
    assert row.attribute_date1 == date(2024, 1, 31)
    assert row.attribute_time1 == time(9, 30)
    assert row.attribute_flag1 == "Y"  # not coerced to a boolean
    assert row.attribute_blob1 == bytes([0, 1])


def test_slots_are_assigned_from_the_bank_matching_the_type(
    app_db: Session, seeded: None
) -> None:
    component = _component_named(app_db, "PersonName")
    slots = customer_data.ensure_slots(app_db, component.id)
    attrs = app_db.scalars(
        select(ComponentAttribute)
        .where(ComponentAttribute.component_id == component.id)
        .order_by(ComponentAttribute.position)
    ).all()
    assert attrs, "PersonName should have seeded attributes"
    for attr in attrs:
        assert slots[attr.id] in banks.bank_for(attr.data_type).names()
    assert len(set(slots.values())) == len(slots)  # no slot shared


def test_a_slot_is_sticky_when_an_attribute_is_added(app_db: Session, seeded: None) -> None:
    component = _component_named(app_db, "PersonName")
    before = customer_data.ensure_slots(app_db, component.id)
    app_db.add(
        ComponentAttribute(
            component_id=component.id, name="NewOne", position=99, data_type="VARCHAR"
        )
    )
    app_db.flush()
    after = customer_data.ensure_slots(app_db, component.id)
    for attribute_id, slot in before.items():
        assert after[attribute_id] == slot  # nothing renumbered
    assert len(after) == len(before) + 1


def test_an_exhausted_bank_raises_rather_than_dropping_an_attribute(
    app_db: Session, seeded: None
) -> None:
    component = _component_named(app_db, "Department")
    for index in range(banks.BANKS["BLOB"].count + 1):
        app_db.add(
            ComponentAttribute(
                component_id=component.id,
                name=f"Attachment{index}",
                position=100 + index,
                data_type="BLOB",
            )
        )
    app_db.flush()
    with pytest.raises(banks.BankFull, match="attribute_blob"):
        customer_data.ensure_slots(app_db, component.id)


def test_an_unknown_data_type_lands_in_the_varchar_bank(app_db: Session, seeded: None) -> None:
    """data_type is a free String(20); an unrecognised or empty one must not
    fail a load."""
    assert banks.bank_for("XMLTYPE").prefix == "attribute"
    assert banks.bank_for("").prefix == "attribute"

    component = _component_named(app_db, "Department")
    app_db.add_all(
        [
            ComponentAttribute(
                component_id=component.id, name="Odd", position=200, data_type="XMLTYPE"
            ),
            ComponentAttribute(
                component_id=component.id, name="Blank", position=201, data_type=""
            ),
        ]
    )
    app_db.flush()
    slots = customer_data.ensure_slots(app_db, component.id)
    by_name = {
        a.name: slots[a.id]
        for a in app_db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component.id)
        ).all()
    }
    varchar_slots = set(banks.BANKS["VARCHAR"].names())
    assert by_name["Odd"] in varchar_slots
    assert by_name["Blank"] in varchar_slots


def test_the_last_tab_column_has_a_slot() -> None:
    """workbook.MAX_COLUMNS columns must all land: no off-by-one at the end."""
    assert customer_data.raw_slot(1) == "attribute1"
    assert customer_data.raw_slot(workbook.MAX_COLUMNS) == f"attribute{workbook.MAX_COLUMNS}"
    assert customer_data.raw_slot(workbook.MAX_COLUMNS) in banks.BANKS["VARCHAR"].names()


def test_every_bank_type_has_a_rule_schema_type() -> None:
    """A rule author sees the same type the column really is."""
    for name, bank in banks.BANKS.items():
        assert rule_schema.TYPE_MAP[name] == bank.sql_type


def test_the_staging_table_types_a_timestamp_attribute() -> None:
    table = rule_schema.staging_table(
        "PersonName", [rule_schema.AttrShape("UpdatedOn", "TIMESTAMP", False, False)]
    )
    column = next(c for c in table.columns if c.attribute == "UpdatedOn")
    assert column.type == "timestamptz"


@pytest.mark.parametrize(
    ("value", "data_type", "expected", "ok"),
    [
        (datetime(2024, 1, 31, 9, 30, tzinfo=UTC), "TIMESTAMP", "2024-01-31 09:30:00+00:00", True),
        ("2024-01-31 09:30", "TIMESTAMP", "2024-01-31 09:30:00", True),
        ("not a time", "TIMESTAMP", "not a time", False),
        (time(9, 30), "TIME", "09:30:00", True),
        ("09:30", "TIME", "09:30:00", True),
        ("half nine", "TIME", "half nine", False),
        (Decimal("1.50"), "NUMBER", "1.50", True),
        ("1,234.5", "NUMBER", "1234.5", True),
        ("abc", "NUMBER", "abc", False),
        ("y", "FLAG", "Y", True),
        ("TRUE", "FLAG", "Y", True),
        ("0", "FLAG", "N", True),
        ("maybe", "FLAG", "maybe", False),
    ],
)
def test_format_value_reads_every_fusion_type(
    value: Any, data_type: str, expected: str, ok: bool
) -> None:
    assert transform.format_value(value, data_type) == (expected, ok)


def test_the_sandbox_builds_the_new_column_types() -> None:
    import sqlalchemy as sa

    assert isinstance(sandbox._sa_type("timestamptz"), sa.DateTime)
    assert isinstance(sandbox._sa_type("time"), sa.Time)
    assert isinstance(sandbox._sa_type("bytea"), sa.LargeBinary)
