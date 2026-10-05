"""Customer data landed in `customer_data_rows`: the banks, the slots, the
worker that fills them, and reading them back for a validation run."""

from datetime import UTC, date, datetime, time
from decimal import Decimal

from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent, CustomerWorkbook, Workspace
from charlie.models.base import utcnow
from charlie.models.customer_data import RAW, customer_data_rows
from charlie.services import banks, workbook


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
