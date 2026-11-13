"""Customer data landed in `customer_data_rows`: the banks, the slots, the
worker that fills them, and reading them back for a validation run."""

from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session, sessionmaker

from charlie import workers
from charlie.config import Settings, get_settings
from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    CustomerWorkbook,
    Workspace,
    WorkspaceComponent,
)
from charlie.models.base import utcnow
from charlie.models.customer_data import RAW, customer_data_rows
from charlie.services import (
    banks,
    customer_data,
    registry,
    rule_schema,
    sandbox,
    staging,
    transform,
    workbook,
)
from tests.conftest import PERSON_ROWS, Api, Ctx, state_of, upload, worker_workbook, xlsx


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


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


def test_slots_are_assigned_from_the_bank_matching_the_type(app_db: Session, seeded: None) -> None:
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
            ComponentAttribute(component_id=component.id, name="Blank", position=201, data_type=""),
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
        (datetime(2024, 1, 31, 9, 30, tzinfo=UTC), "TIMESTAMP", "2024/01/31", True),
        ("2024-01-31 09:30", "TIMESTAMP", "2024/01/31", True),
        ("not a time", "TIMESTAMP", "not a time", False),
        # An Excel date cell lands as text, so a DATE attribute must still
        # read it back after the round trip through a varchar bank.
        ("2024-01-15 00:00:00", "DATE", "2024/01/15", True),
        ("2024-01-15 09:30:00", "DATE", "2024/01/15", True),
        ("2024-01-15T00:00:00", "DATE", "2024/01/15", True),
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
        # A date cell, for an attribute that never said it held dates. Excel
        # has one cell type for a date and a date with a time, so a cell
        # showing 15/01/2024 arrives as that day at midnight exactly: it is
        # written as the date it is, not as a time nobody typed.
        (datetime(2024, 1, 15), "VARCHAR", "2024/01/15", True),
        (datetime(2024, 1, 15), "", "2024/01/15", True),
        (datetime(2024, 1, 15), "CLOB", "2024/01/15", True),
        (date(2024, 1, 15), "VARCHAR", "2024/01/15", True),
        # A time of day that really is in the sheet stays on it.
        (datetime(2024, 1, 15, 9, 30), "VARCHAR", "2024-01-15 09:30:00", True),
        (datetime(2024, 1, 15, 0, 0, 0, 500), "VARCHAR", "2024-01-15 00:00:00.000500", True),
        # And so does a zone, which no spreadsheet produces and which cannot
        # be dropped without losing what the value says.
        (
            datetime(2024, 1, 15, tzinfo=UTC),
            "VARCHAR",
            "2024-01-15 00:00:00+00:00",
            True,
        ),
        # An attribute that asked for a timestamp is written as the day too:
        # its cell is a date like any other, and no time of day is written.
        (datetime(2024, 1, 15), "TIMESTAMP", "2024/01/15", True),
        (datetime(2024, 1, 15, 9, 30), "TIMESTAMP", "2024/01/15", True),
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


def test_uploading_a_workbook_queues_it_for_landing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    response = upload(
        login("user"),
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "worker.xlsx",
    )
    assert response.status_code == 201, response.text
    book = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    assert book.status == "Queued"
    assert book.next_poll_at is not None
    # Nothing lands in the request: that is the worker's job.
    assert app_db.scalar(select(func.count()).select_from(customer_data_rows)) == 0


def _upload(ctx: Ctx, api: Api, sheets: dict[str, list[list[Any]]], name: str = "w.xlsx") -> Any:
    return upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", xlsx(sheets), name
    )


def test_the_worker_lands_a_tab_into_the_varchar_banks(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    _upload(
        ctx,
        login("user"),
        {"PersonName": [["LegislationCode", "LastName"], ["US", "Smith"], ["GB", "Jones"]]},
    )
    assert customer_data.land_one(maker) is True

    component = _component_named(app_db, "PersonName")
    rows = app_db.execute(
        select(customer_data_rows)
        .where(customer_data_rows.c.component_id == component.id)
        .order_by(customer_data_rows.c.record_no)
    ).all()
    assert [(r.record_no, r.attribute1, r.attribute2) for r in rows] == [
        (1, "US", "Smith"),
        (2, "GB", "Jones"),
    ]
    assert all(r.stage == RAW for r in rows)
    assert all(r.sheet_name == "PersonName" for r in rows)

    progress = app_db.get(ComponentProgress, (ctx.workspace["id"], component.id))
    assert progress is not None
    assert progress.landed_rows == 2
    assert progress.landed_at is not None


def test_a_blank_header_cell_survives_the_round_trip(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A column with no header cannot be named, so it takes no slot. What
    matters is that landing and raw_sheet agree: read_shapes drops blank
    headers and read_sheet keeps them, and pairing values with the wrong
    header is the bug this pins."""
    _upload(
        ctx,
        login("user"),
        {"PersonName": [["LegislationCode", "", "LastName"], ["US", "ignored", "Smith"]]},
    )
    while customer_data.land_one(maker):
        pass
    component = _component_named(app_db, "PersonName")
    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    assert row.attribute1 == "US"
    assert row.attribute2 == "Smith"  # the unnamed column took no slot
    assert row.attribute3 is None

    # And the read side pairs each header with its own value.
    sheet = customer_data.raw_sheet(app_db, ctx.workspace["id"], component)
    assert sheet is not None
    assert list(zip(sheet.headers, sheet.rows[0], strict=True)) == [
        ("LegislationCode", "US"),
        ("LastName", "Smith"),
    ]


def test_a_cell_longer_than_the_bank_is_shortened_not_rejected(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """varchar(240) raises on overflow in PostgreSQL and accepts silently in
    SQLite, so the shortening is done in Python where both agree."""
    _upload(ctx, login("user"), {"PersonName": [["LastName"], ["x" * 500]]})
    customer_data.land_one(maker)
    component = _component_named(app_db, "PersonName")
    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    assert len(row.attribute1) == banks.VARCHAR_LIMIT
    progress = app_db.get(ComponentProgress, (ctx.workspace["id"], component.id))
    assert progress is not None
    assert any("shortened" in str(n) for n in progress.land_notes)


def test_a_re_upload_supersedes_a_workbook_still_landing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Old"]]}, "a.xlsx")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["New"]]}, "b.xlsx")

    while customer_data.land_one(maker):
        pass

    component = _component_named(app_db, "PersonName")
    rows = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).all()
    assert [r.attribute1 for r in rows] == ["New"]
    current = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    assert current.status == "Landed"
    superseded = app_db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.current.is_(False))
    ).all()
    assert all(b.status in {"Queued", "Landing"} for b in superseded)  # never claimed again


def test_landing_resumes_without_landing_a_tab_twice(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Landing commits per tab, so a worker killed mid-workbook resumes."""
    _upload(
        ctx,
        login("user"),
        {
            "PersonName": [["LastName"], ["Smith"]],
            "Work Relationship": [["LegalEmployerName"], ["ACME"]],
        },
    )
    # One claim lands one tab. Calling again is the restarted worker.
    assert customer_data.land_one(maker) is True
    first = app_db.scalar(select(func.count()).select_from(customer_data_rows))
    passes = 1
    while customer_data.land_one(maker):
        passes += 1
    total = app_db.scalar(select(func.count()).select_from(customer_data_rows))
    assert first == 1  # a tab at a time, not the whole workbook
    assert total == 2  # each tab landed once
    book = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    assert book.status == "Landed"
    assert book.next_poll_at is None  # nothing left to claim


def test_run_once_lands_a_queued_workbook(
    login: Callable[[str], Api],
    ctx: Ctx,
    app_db: Session,
    maker: sessionmaker[Session],
    settings: Settings,
) -> None:
    _upload(ctx, login("user"), {"PersonName": [["LastName"], ["Smith"]]})
    assert workers.run_once(maker, settings) >= 1
    assert app_db.scalar(select(func.count()).select_from(customer_data_rows)) == 1


def test_the_transform_writes_typed_values_into_the_workspaces_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A DATE attribute reaches its own table as a date, in the column the
    registry gave it - and the raw rows are still there, because the mapped
    values no longer overwrite them."""
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["EffectiveStartDate"], ["2024-01-31"]]})
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()
    component = _component_named(app_db, "PersonName")

    column = next(
        row
        for row in registry.live(app_db, ctx.workspace["id"], component.id)
        if row.name == "EffectiveStartDate"
    )
    assert column.column_name == "EffectiveStartDate"
    assert column.data_type == "DATE"

    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    assert link is not None and link.table_name == "PersonName"
    table = staging.table_of(
        ctx.workspace["id"],
        link.table_name,
        registry.live(app_db, ctx.workspace["id"], component.id),
        postgres=app_db.get_bind().dialect.name == "postgresql",
    )
    row = app_db.execute(select(table)).one()
    assert getattr(row, column.column_name) == date(2024, 1, 31)
    assert row.line_number == 2  # line 1 of the .dat is METADATA

    # The raw landing is untouched: a second transform reads the rows, not the
    # stored file, which is what overwriting the banks in place prevented.
    raw = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    assert raw.stage == RAW
    assert raw.attribute1 == "2024-01-31"


def test_a_cell_that_will_not_convert_is_kept_as_its_text(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """One bad date does not fail the load: the typed column holds NULL and
    the text itself is kept, so validation can report what the customer
    wrote rather than an empty cell that reads as clean."""
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["EffectiveStartDate"], ["not a date"]]})
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()
    component = _component_named(app_db, "PersonName")

    rows = registry.live(app_db, ctx.workspace["id"], component.id)
    column = next(row for row in rows if row.name == "EffectiveStartDate")
    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    assert link is not None
    table = staging.table_of(
        ctx.workspace["id"],
        link.table_name,
        rows,
        postgres=app_db.get_bind().dialect.name == "postgresql",
    )
    row = app_db.execute(select(table)).one()
    assert getattr(row, column.column_name) is None  # a date column cannot hold it
    assert row.unreadable == {column.column_name: "not a date"}

    # And the tally the built-in check reads, counted in the same pass.
    assert link.staged_rows == 1
    assert link.staged_unreadable == 1
    assert link.staged_unreadable_sample == [["2", "EffectiveStartDate", "not a date"]]


def test_raw_sheet_feeds_transform_without_touching_the_file(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    _upload(ctx, login("user"), {"PersonName": [["LastName", "LegislationCode"], ["Smith", "US"]]})
    while customer_data.land_one(maker):
        pass
    component = _component_named(app_db, "PersonName")
    sheet = customer_data.raw_sheet(app_db, ctx.workspace["id"], component)
    assert sheet is not None
    assert sheet.headers == ["LastName", "LegislationCode"]
    assert sheet.rows == [["Smith", "US"]]


def test_the_staged_rows_read_back_as_the_hdl_text_they_came_from(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The .dat and the Review preview read the table, so what comes back out
    of it has to be the text that went in."""
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["EffectiveStartDate"], ["2024-01-31"]]})
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()
    component = _component_named(app_db, "PersonName")

    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert "EffectiveStartDate" in headers
    assert rows[0][headers.index("EffectiveStartDate")] == "2024/01/31"


def test_a_run_reads_the_landed_rows_not_the_file(
    login: Callable[[str], Api],
    ctx: Ctx,
    maker: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The .xlsx reader is made to fail: the run still works, because the rows
    come from customer_data_rows."""
    analyst = login("user")
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    sent = upload(analyst, path, xlsx({"PersonName": PERSON_ROWS}), "worker.xlsx")
    assert sent.status_code == 201
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    def refuse(*_: Any, **__: Any) -> None:
        raise AssertionError("read the file, not the table")

    monkeypatch.setattr(transform, "rows_from_xlsx", refuse)
    response = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert response.status_code == 201, response.text
    run = response.json()
    assert run["status"] == "Passed" and run["records"] == 2


def test_the_journey_reports_what_landed(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Smith"], ["Jones"]]})
    while customer_data.land_one(maker):
        pass

    journey = analyst.get(f"{ctx.base}/journey").json()
    person = state_of(journey, ctx.person)
    assert person["landedRows"] == 2
    assert person["landedAt"] is not None
    assert person["landNotes"] == []
    assert journey["workbooks"][0]["status"] == "Landed"

    # A component whose tab is missing says so rather than staying silent.
    missing = state_of(journey, ctx.assignment)
    assert missing["landedRows"] == 0
    assert any("no tab named Assignment" in n for n in missing["landNotes"])


def test_a_re_upload_clears_the_previous_landing_at_once(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Between a re-upload and the worker reaching that tab, the old
    workbook's rows must not be readable and its count must not be shown:
    a validate run in that window would otherwise check superseded data and
    report it as current."""
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Old"]]}, "a.xlsx")
    while customer_data.land_one(maker):
        pass
    component = _component_named(app_db, "PersonName")

    _upload(ctx, analyst, {"PersonName": [["LastName"], ["New"]]}, "b.xlsx")
    app_db.expire_all()

    # Before the worker runs at all:
    assert app_db.scalar(select(func.count()).select_from(customer_data_rows)) == 0
    progress = app_db.get(ComponentProgress, (ctx.workspace["id"], component.id))
    assert progress is not None
    assert progress.landed_rows == 0
    assert progress.landed_at is None
    assert progress.landed_workbook_id is None
    assert progress.land_notes == []

    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["landedRows"] == 0


def _check(run: dict[str, Any], name: str) -> dict[str, Any]:
    return next(c for c in run["results"] if c["name"] == name)


def test_an_unreadable_date_is_still_reported_on_the_table_path(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The whole point of the swap is that validation sees the same thing it
    saw from the file. A date that cannot be read must be reported as such,
    not silently blanked into a clean empty cell."""
    analyst = login("user")
    rows = [list(PERSON_ROWS[0]), list(PERSON_ROWS[1])]
    at = rows[0].index("EffectiveStartDate")
    rows[1][at] = "not a date"

    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(analyst, path, xlsx({"PersonName": rows}), "worker.xlsx").status_code == 201
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    readable = _check(run, "Dates and numbers are readable")
    assert readable["status"] == "Failed", readable
    assert readable["findings"] == 1
    assert any("not a date" in str(cell) for row in readable["sample"] for cell in row)


def test_an_unreadable_number_is_still_reported_on_the_table_path(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The same for NUMBER: Decimal("abc") fails, and the text must survive."""
    component = _component_named(app_db, "PersonName")
    app_db.add(
        ComponentAttribute(
            component_id=component.id, name="Headcount", position=50, data_type="NUMBER"
        )
    )
    app_db.commit()

    analyst = login("user")
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    rows = [[*PERSON_ROWS[0], "Headcount"], [*PERSON_ROWS[1], "abc"]]
    assert upload(analyst, path, xlsx({"PersonName": rows}), "worker.xlsx").status_code == 201
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    readable = _check(run, "Dates and numbers are readable")
    assert readable["status"] == "Failed", readable
    assert any("abc" in str(cell) for row in readable["sample"] for cell in row)


def test_a_readable_file_still_passes_on_the_table_path(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The guard against over-correcting: clean data must still pass, and a
    genuinely empty cell is readable, not unreadable."""
    analyst = login("user")
    rows = [list(PERSON_ROWS[0]), list(PERSON_ROWS[1]), list(PERSON_ROWS[2])]
    rows[2][rows[0].index("FirstName")] = ""  # blank, and not required
    path = f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook"
    assert upload(analyst, path, xlsx({"PersonName": rows}), "worker.xlsx").status_code == 201
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    assert _check(run, "Dates and numbers are readable")["status"] == "Passed"
    assert run["records"] == 2


# --------------------------------------------------- the Transform cell's text
def test_every_type_format_value_handles_has_words_for_it() -> None:
    """The guard that keeps the workspace's Transform cell honest.

    The cell is generated from `transform.DESCRIPTIONS`, so a type that
    `format_value` starts treating specially without gaining a description
    would show an empty cell while the loader quietly reshaped the value, and
    a description for a type `format_value` ignores would promise a
    transformation that never happens. This reads the branches out of
    `format_value` itself so neither can pass review.
    """
    import inspect
    import re

    branches = set(
        re.findall(r'data_type == "([A-Z]+)"', inspect.getsource(transform.format_value))
    )
    assert branches, "format_value no longer compares data_type to literals; update this test"
    assert branches == set(transform.DESCRIPTIONS)


@pytest.mark.parametrize("data_type", sorted(transform.DESCRIPTIONS))
def test_a_described_type_really_does_reshape_a_value(data_type: str) -> None:
    """A description is only honest if the type changes something."""
    sample = {
        "DATE": "2024-01-15",
        "TIMESTAMP": "2024-01-15 09:30",
        "TIME": "09:30",
        "NUMBER": "1,234.50",
        "FLAG": "true",
    }[data_type]
    formatted, ok = transform.format_value(sample, data_type)
    assert ok
    assert formatted != sample


@pytest.mark.parametrize("data_type", ["VARCHAR", "CLOB", "BLOB", "", "varchar"])
def test_a_type_without_a_description_passes_values_through(data_type: str) -> None:
    assert transform.describe(data_type) == ""
    assert transform.format_value("  Ada Lovelace  ", data_type) == ("Ada Lovelace", True)


def test_describe_reads_the_instances_own_spelling() -> None:
    """The pod's report spells types in upper case, but not always."""
    assert transform.describe("date") == transform.describe("DATE") != ""
    assert transform.describe(" NUMBER ") == transform.DESCRIPTIONS["NUMBER"]


# ------------------------------------------- landing and transform, out of step
def test_a_transform_before_landing_still_stages_every_row(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """Landing is queued to the worker and the transform endpoint is not, so
    the two can run in either order.

    Until a0023 the transform wrote the mapped values over the landed rows by
    record number and ignored a rowcount of zero, so a record that had not
    landed yet was silently dropped. The staging table is replaced whole and
    has no landed rows to match against, so the order cannot matter.
    """
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Ayers"], ["Bello"], ["Cruz"]]})
    # The worker has not run: nothing has landed.
    component = _component_named(app_db, "PersonName")
    assert (
        app_db.scalar(
            select(func.count())
            .select_from(customer_data_rows)
            .where(customer_data_rows.c.component_id == component.id)
        )
        == 0
    )

    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert [r[headers.index("LastName")] for r in rows] == ["Ayers", "Bello", "Cruz"]


def test_a_transform_racing_a_half_landed_tab_stages_every_row(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The shape the CI failure took: the worker committed its landing partway
    through the write, so some record numbers matched and some did not, and
    the run reported 2 of 6 records one attempt and 4 of 6 the next.
    """
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Ayers"], ["Bello"], ["Cruz"]]})
    while customer_data.land_one(maker):
        pass
    component = _component_named(app_db, "PersonName")
    # As if the worker had only reached the third row when the transform read.
    app_db.execute(
        delete(customer_data_rows).where(
            customer_data_rows.c.component_id == component.id,
            customer_data_rows.c.record_no < 3,
        )
    )
    app_db.commit()

    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()

    # Whatever the transform could read, the table holds exactly that and says
    # so. The count the run reports and the count the transform wrote agree by
    # construction now: one write, one transaction, one place. Comparing the
    # two and guessing which was right is what reported 2 of 6.
    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    progress = app_db.get(ComponentProgress, (ctx.workspace["id"], component.id))
    assert link is not None and progress is not None
    assert link.staged_rows == progress.transformed_rows
    assert staging.completeness(app_db, ctx.workspace["id"], component) == ""
    _, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert len(rows) == progress.transformed_rows


def test_a_run_refuses_an_incomplete_staged_set(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """What replaced the row-count fallback: a set that is not whole stops the
    run. Reporting a run over fewer records than the analyst transformed is
    worse than not running at all, and guessing which source was right is
    what produced the 2-of-6 failure.
    """
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": [["LastName"], ["Ayers"], ["Bello"], ["Cruz"]]})
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200
    app_db.expire_all()
    component = _component_named(app_db, "PersonName")

    passed = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert passed.status_code == 201, passed.text
    assert passed.json()["records"] == 3

    # Rows taken out from underneath it, as a partial write would have left.
    rows = registry.live(app_db, ctx.workspace["id"], component.id)
    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    assert link is not None
    table = staging.table_of(
        ctx.workspace["id"],
        link.table_name,
        rows,
        postgres=app_db.get_bind().dialect.name == "postgresql",
    )
    app_db.execute(delete(table).where(table.c.line_number > 2))
    app_db.commit()

    refused = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert refused.status_code == 409
    assert "incomplete" in refused.json()["detail"]
    assert "Run the transform again" in refused.json()["detail"]


def test_a_progress_row_written_between_the_read_and_the_insert_is_taken(
    app_db: Session, seeded: None, maker: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The worker lands a tab (`land_tab`) while a request saves source keys
    or transforms (`routers/journey`), and both create this row if it is
    missing. Both checked and then inserted, so when the other writer
    committed in between, the loser violated pk_component_progress and the
    request answered 500.

    In CI that failed `a passing validation marks the component, and
    transforming again clears it`, and because the 500 landed inside
    readyToValidate the test never reached its own cleanup: the workspace it
    made leaked, and the analyst in phase1 then counted three workspaces
    where it expects two.

    The race is reproduced by holding the loser's read at None over the
    winner's commit, which is exactly the window the two writers had.
    """
    component = _component_named(app_db, "PersonName")
    workspace_id = app_db.scalars(select(Workspace.id).order_by(Workspace.id)).first()
    assert workspace_id is not None
    app_db.execute(
        delete(ComponentProgress).where(
            ComponentProgress.workspace_id == workspace_id,
            ComponentProgress.component_id == component.id,
        )
    )
    app_db.commit()

    with maker() as winner:  # the other writer gets there first
        customer_data.ensure_progress(winner, workspace_id, component.id)
        winner.commit()

    real_get = Session.get
    missed = {"once": False}

    def reads_nothing_the_first_time(self: Session, entity: Any, ident: Any, **kw: Any) -> Any:
        """The loser's own read, taken before the winner committed."""
        if entity is ComponentProgress and not missed["once"] and not kw.get("populate_existing"):
            missed["once"] = True
            return None
        return real_get(self, entity, ident, **kw)

    monkeypatch.setattr(Session, "get", reads_nothing_the_first_time)

    with maker() as loser:
        row = customer_data.ensure_progress(loser, workspace_id, component.id)
        loser.commit()
        assert missed["once"], "the read was held at None, so the insert was attempted"
        assert row.workspace_id == workspace_id
        assert row.component_id == component.id

    assert (
        app_db.scalar(
            select(func.count())
            .select_from(ComponentProgress)
            .where(
                ComponentProgress.workspace_id == workspace_id,
                ComponentProgress.component_id == component.id,
            )
        )
        == 1
    )


# --------------------------------------------------------------- the preview
# Choosing a file in the Customer Data dialog reads it before anything is
# kept, so the table under it describes the file in the dialog rather than
# the workbook already loaded. What that is worth rests on two things: that
# it reads the file the way the upload would, and that it keeps nothing.


def _preview(ctx: Ctx, api: Api, data: bytes, name: str = "w.xlsx") -> Any:
    return upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook/preview", data, name
    )


def test_a_preview_reads_the_file_the_upload_would_land(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The same reader: the same sheets matched to the same components, and
    the same rows counted under the same header row."""
    analyst = login("user")
    read = _preview(ctx, analyst, worker_workbook())
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["fileName"] == "w.xlsx"
    found = {c["componentId"]: c for c in body["components"]}
    assert found[ctx.person]["sheet"]["name"] == "PersonName"
    assert found[ctx.person]["sheet"]["rows"] == len(PERSON_ROWS) - 1
    # A component the workbook has no sheet for says so rather than guessing.
    assert found[ctx.relationship]["sheet"] is None

    # And what it said is what the upload then lands.
    _upload(ctx, analyst, {"PersonName": PERSON_ROWS, "Assignment": [["AssignmentNumber"], ["E1"]]})
    journey = analyst.get(f"{ctx.base}/journey").json()
    assert state_of(journey, ctx.person)["sheet"]["rows"] == found[ctx.person]["sheet"]["rows"]


def test_a_preview_keeps_nothing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, files_dir: Path
) -> None:
    """The point of reading before uploading is that the workbook that is
    loaded is still loaded, and the rows it landed are still landed. A
    preview that took them out would be the thing it exists to avoid."""
    analyst = login("user")
    _upload(ctx, analyst, {"PersonName": PERSON_ROWS})
    before = analyst.get(f"{ctx.base}/journey").json()
    files_before = sorted(p.name for p in files_dir.rglob("*") if p.is_file())

    read = _preview(ctx, analyst, xlsx({"PersonName": [PERSON_ROWS[0], *[PERSON_ROWS[1]] * 3]}))
    assert read.status_code == 200, read.text
    # Three rows in the chosen file, two in the one that is loaded, and the
    # journey still says two.
    assert read.json()["components"][0]["sheet"]["rows"] == 3
    assert analyst.get(f"{ctx.base}/journey").json() == before
    assert (
        app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current))
        .one()
        .sheets[0]["rows"]
        == len(PERSON_ROWS) - 1
    )
    assert sorted(p.name for p in files_dir.rglob("*") if p.is_file()) == files_before


def test_a_preview_counts_the_columns_a_mapping_would_be_about(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The extra columns are the file's too: a workbook that adds one says so
    before it is uploaded, not after."""
    read = _preview(
        ctx,
        login("user"),
        xlsx({"PersonName": [["PersonNumber", "LastName", "Cost Centre"], ["100", "Doe", "FIN"]]}),
    )
    found = {c["componentId"]: c for c in read.json()["components"]}
    assert found[ctx.person]["flexfields"] == 1


def test_a_preview_names_the_sheets_no_component_answers_to(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A cover sheet is ordinary; a misspelt tab name reads exactly like a
    missing one, so both are named rather than quietly dropped."""
    read = _preview(
        ctx, login("user"), xlsx({"PersonName": PERSON_ROWS, "Read me first": [["Notes"], ["hi"]]})
    )
    assert read.json()["unmatched"] == ["Read me first"]


def test_a_file_that_cannot_be_read_is_refused_before_it_is_uploaded(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Refused by the reader the upload uses, which is the whole point of
    there being one reader: learning it here costs nothing."""
    read = _preview(ctx, login("user"), b"this is not a workbook")
    assert read.status_code == 400
    assert "xlsx" in read.json()["detail"]
