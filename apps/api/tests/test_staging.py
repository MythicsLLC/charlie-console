"""The workspace's own staging table (a0023): the registry that names its
columns, the DDL that creates and widens it, and the reads that depend on it.

The PostgreSQL-only behaviour - schemas, grants, reading in place - is marked
`postgres` and runs in CI, which migrates and runs the suite against
PostgreSQL 18. Locally the same tests skip and the rest still cover the
registry, the writes and the reads.
"""

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, insert, inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import get_settings
from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    CustomerWorkbook,
    WorkspaceComponent,
)
from charlie.models.base import utcnow
from charlie.models.customer_data import MAPPED, customer_data_rows
from charlie.services import customer_data, files, registry, rule_schema, staging
from charlie.services import transform as tx
from tests.conftest import Api, Ctx, upload, xlsx

pytestmark = pytest.mark.usefixtures("seeded")


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


def _postgres(db: Session) -> bool:
    return db.get_bind().dialect.name == "postgresql"


def needs_postgres(db: Session) -> None:
    """Schemas, grants and the search path exist only there. CI migrates and
    runs this suite against PostgreSQL 18; locally these skip."""
    if not _postgres(db):
        pytest.skip("needs PostgreSQL")


def _component(db: Session, name: str) -> CatalogComponent:
    return db.scalars(select(CatalogComponent).where(CatalogComponent.name == name)).first()  # type: ignore[return-value]


def _transform(ctx: Ctx, analyst: Api, maker: sessionmaker[Session], sheets: Any) -> None:
    upload(
        analyst, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", xlsx(sheets), "w.xlsx"
    )
    while customer_data.land_one(maker):
        pass
    sent = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert sent.status_code == 200, sent.text


def _table(db: Session, workspace_id: int, component: CatalogComponent) -> Any:
    link = db.get(WorkspaceComponent, (workspace_id, component.id))
    assert link is not None and link.table_name
    return staging.table_of(
        workspace_id,
        link.table_name,
        registry.live(db, workspace_id, component.id),
        postgres=_postgres(db),
    )


# ------------------------------------------------------------------ naming
def test_an_attribute_keeps_the_name_hdl_spells_it_by() -> None:
    """The column is the attribute: `PersonNumber`, not `person_number`, so
    the word in the SQL is the word in the HDL template.

    Two attributes that differ only in case take two columns. What the schema
    builder used to do here was keep the first and drop the second, so one
    attribute vanished from every rule silently."""
    taken: set[str] = set(registry.BOOKKEEPING)
    first = rule_schema.identifier("PersonNumber", taken)
    taken.add(first)
    second = rule_schema.identifier("personnumber", taken)
    assert first == "PersonNumber"
    assert second == "personnumber_2"
    # A name with nothing in it that an identifier may not hold.
    assert rule_schema.identifier("National Identifier", set()) == "National_Identifier"


def test_an_attribute_may_not_take_a_bookkeeping_column() -> None:
    """A component really can have an attribute called line_number."""
    assert rule_schema.identifier("line_number", set(registry.BOOKKEEPING)) == "line_number_2"


def test_a_long_name_is_truncated_to_an_identifier_postgresql_accepts() -> None:
    name = "Extremely" + "Long" * 30 + "AttributeName"
    column = rule_schema.identifier(name, set())
    assert len(column.encode()) <= rule_schema.LIMIT
    # And a second one that truncates to the same base still differs.
    other = rule_schema.identifier(name, {column})
    assert other != column
    assert len(other.encode()) <= rule_schema.LIMIT


def test_a_reserved_word_and_a_leading_digit_are_made_readable_back() -> None:
    """`SELECT order FROM x` is a syntax error and `1stName` is not a name at
    all; a rule author should never have to know why. The reserved word keeps
    its own name and is written quoted."""
    assert rule_schema.identifier("Order", set()) == "Order"
    assert rule_schema.sql_name("Order") == '"Order"'
    assert rule_schema.sql_name("order") == '"order"'
    assert rule_schema.identifier("1stName", set()).startswith("_1")


def test_a_plain_lower_case_name_is_written_without_quotes() -> None:
    """The bookkeeping columns, and a reference table: nothing to quote."""
    assert rule_schema.sql_name("line_number") == "line_number"
    assert rule_schema.sql_name("ref_lookup") == "ref_lookup"
    assert rule_schema.sql_name("PersonName") == '"PersonName"'


# ---------------------------------------------------------------- registry
def test_a_column_is_assigned_once_and_keeps_its_name(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    component = _component(app_db, "PersonName")
    wanted = [registry.Wanted("LastName", "VARCHAR", None, registry.CATALOG)]
    first = registry.ensure(app_db, ctx.workspace["id"], component.id, wanted)
    names = {row.name: row.column_name for row in first}

    again = registry.ensure(app_db, ctx.workspace["id"], component.id, wanted)
    assert {row.name: row.column_name for row in again} == names


def test_a_change_of_type_retires_the_row_and_takes_a_new_column(ctx: Ctx, app_db: Session) -> None:
    """The old column still holds values of the old type in the rows beneath
    it, so it is left where it is and a new one is allocated."""
    component = _component(app_db, "PersonName")
    before = registry.ensure(
        app_db, ctx.workspace["id"], component.id, [registry.Wanted("Salary", "VARCHAR")]
    )
    was = next(row for row in before if row.name == "Salary").column_name

    after = registry.ensure(
        app_db, ctx.workspace["id"], component.id, [registry.Wanted("Salary", "NUMBER")]
    )
    now = next(row for row in after if row.name == "Salary")
    assert now.column_name != was
    assert now.data_type == "NUMBER"

    retired = [
        row
        for row in registry.all_rows(app_db, ctx.workspace["id"], component.id)
        if row.retired_at is not None
    ]
    assert [row.column_name for row in retired] == [was]
    # And the retired name is never handed out again.
    fresh = registry.ensure(
        app_db, ctx.workspace["id"], component.id, [registry.Wanted("Salary Band", "VARCHAR")]
    )
    assert next(r for r in fresh if r.name == "Salary Band").column_name != was


def test_a_pods_extra_segment_becomes_a_column_the_catalog_does_not_have(
    ctx: Ctx, app_db: Session
) -> None:
    """A descriptive flexfield segment this instance reports and the golden
    template does not carry. It cannot go in `component_attributes`, which
    every workspace shares, and it cannot have a column named after it: the
    table is one shape for every workspace, and no shape can anticipate a
    name only one customer's instance has. It takes a reserved slot."""
    component = _component(app_db, "PersonName")
    rows = registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("PER_INFO_DFF_Cost_Centre", "VARCHAR", None, registry.POD)],
    )
    segment = next(row for row in rows if row.name == "PER_INFO_DFF_Cost_Centre")
    assert segment.attribute_id is None
    assert segment.source == registry.POD
    assert segment.column_name == "flex1"


def test_each_flexfield_takes_the_next_slot_and_keeps_it(ctx: Ctx, app_db: Session) -> None:
    component = _component(app_db, "PersonName")
    first = registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("Cost Centre", "VARCHAR", None, registry.POD)],
    )
    second = registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [
            registry.Wanted("Cost Centre", "VARCHAR", None, registry.POD),
            registry.Wanted("Project Code", "VARCHAR", None, registry.POD),
        ],
    )
    slots = {row.name: row.column_name for row in second}
    assert slots["Cost Centre"] == "flex1"  # unmoved by the one that came after
    assert slots["Project Code"] == "flex2"
    assert {row.column_name for row in first} <= set(slots.values())


def test_a_flexfield_is_carried_as_text_whatever_it_calls_itself(ctx: Ctx, app_db: Session) -> None:
    """A slot cannot be a date in one workspace and a number in the next, so
    it is text and the customer's own writing is what lands in it."""
    component = _component(app_db, "PersonName")
    rows = registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("Joined On", "DATE", None, registry.POD)],
    )
    segment = next(row for row in rows if row.name == "Joined On")
    assert segment.column_name == "flex1" and segment.data_type == "VARCHAR"


def test_a_flexfield_keeps_its_slot_however_the_pod_types_it(ctx: Ctx, app_db: Session) -> None:
    """A slot is text and the pod calls the segment a DATE. That is not a type
    that changed - it is what a flexfield is - so it must not take a new slot.

    Read as a change, every run retired the row and took the next slot along:
    a component with one DATE or NUMBER segment worked through all fifteen in
    fifteen transforms, and the sixteenth answered Transform with a 500.
    """
    component = _component(app_db, "PersonName")
    wanted = [registry.Wanted("Joined On", "DATE", None, registry.POD)]
    for _ in range(3):
        registry.ensure(app_db, ctx.workspace["id"], component.id, wanted)
    rows = registry.live(app_db, ctx.workspace["id"], component.id)
    assert [row.column_name for row in rows if row.name == "Joined On"] == ["flex1"]
    # Nothing was retired, so nothing is quietly holding a slot it cannot use.
    assert registry.all_rows(app_db, ctx.workspace["id"], component.id) == rows


def test_a_slot_nothing_is_using_comes_back(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Two kinds of slot are nobody's: one retired by the type comparison
    0873a64 fixed, and one the pod took for an attribute no template carries,
    which nothing asks for any more. Both come back - unless the column has
    something in it, where a new attribute would read as the old one."""
    analyst = login("user")
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    workspace_id = ctx.workspace["id"]
    registry.ensure(
        app_db,
        workspace_id,
        component.id,
        [registry.Wanted(f"Segment {n}", "VARCHAR", None, registry.POD) for n in range(4)],
    )
    # flex2 and flex3 as the old comparison left them: retired, each still
    # holding its slot. flex1 and flex4 are live, and unwanted from here on.
    for row in registry.live(app_db, workspace_id, component.id):
        if row.column_name in ("flex2", "flex3"):
            row.retired_at = utcnow()
    # One of them was written to, so its slot is not free however retired it is.
    table = _table(app_db, workspace_id, component)
    app_db.execute(table.update().values(flex3="kept"))
    app_db.flush()

    freed = staging.reclaim_slots(app_db, workspace_id, component, wanted=set())

    assert set(freed) == {"flex1", "flex2", "flex4"}
    held = {row.column_name for row in registry.all_rows(app_db, workspace_id, component.id)}
    assert "flex3" in held, "a slot with values in it stays where it is"
    assert {"flex1", "flex2", "flex4"}.isdisjoint(held)
    # And the next attribute to need a slot takes one that came back rather
    # than a fifth that nothing had room for.
    fresh = registry.ensure(
        app_db,
        workspace_id,
        component.id,
        [registry.Wanted("Next segment", "VARCHAR", None, registry.POD)],
    )
    assert next(r for r in fresh if r.name == "Next segment").column_name == "flex1"


def test_the_pod_does_not_widen_a_component_the_template_has_not(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Oracle reports an entity's whole attribute list, not that instance's
    flexfields, so every name in it the template does not carry used to land
    in a slot: Worker arrived holding GUID, PersonId and DateOfDeath, none of
    them in anybody's template and none of them ever filled."""
    from tests.test_pod_attributes_api import seed_pod

    analyst = login("user")
    seed_pod(
        maker,
        ctx.workspace["podId"],
        metadata=[
            {"attribute_name": "LastName", "data_type": "VARCHAR"},
            {"attribute_name": "PersonId", "data_type": "NUMBER"},
            {"attribute_name": "DateOfDeath", "data_type": "DATE"},
        ],
    )
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")

    rows = registry.live(app_db, ctx.workspace["id"], component.id)
    assert [row.name for row in rows if row.source != registry.CATALOG] == []
    assert "LastName" in {row.name for row in rows}
    # And the grid shows no flexfield, because there is none.
    shown = analyst.get(f"{ctx.base}/components/{component.id}/attributes").json()
    assert [a["name"] for a in shown if a["flexfield"]] == []


def test_a_transform_with_no_slot_left_says_what_to_do(
    login: Callable[[str], Api],
    ctx: Ctx,
    maker: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """NoFlexSlot already carries the sentence an analyst needs. It escaped the
    endpoint as an internal server error, which carries nothing."""
    from charlie.routers import journey as journey_router

    analyst = login("user")
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["LastName"], ["Smith"]]}),
        "w.xlsx",
    )
    while customer_data.land_one(maker):
        pass

    def full(*args: Any, **kwargs: Any) -> Any:
        raise registry.NoFlexSlot(
            "A component carries 15 flexfields at most, and this one already has "
            "that many. Drop one before adding another."
        )

    monkeypatch.setattr(journey_router.registry, "ensure", full)
    sent = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert sent.status_code == 409, sent.text
    assert "15 flexfields at most" in sent.json()["detail"]


def test_a_sixteenth_flexfield_is_refused_with_what_to_do(ctx: Ctx, app_db: Session) -> None:
    component = _component(app_db, "PersonName")
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [
            registry.Wanted(f"Segment {n}", "VARCHAR", None, registry.POD)
            for n in range(rule_schema.FLEX)
        ],
    )
    with pytest.raises(registry.NoFlexSlot) as refused:
        registry.ensure(
            app_db,
            ctx.workspace["id"],
            component.id,
            [registry.Wanted("One too many", "VARCHAR", None, registry.POD)],
        )
    assert "15 flexfields at most" in str(refused.value)


# --------------------------------------------------------------------- DDL
def test_the_table_is_created_on_the_first_transform(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    component = _component(app_db, "PersonName")
    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    assert link is not None and link.table_name == "", "no table before a transform"

    _transform(ctx, login("user"), maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()

    link = app_db.get(WorkspaceComponent, (ctx.workspace["id"], component.id))
    assert link is not None and link.table_name == "PersonName"
    table = _table(app_db, ctx.workspace["id"], component)
    assert inspect(app_db.connection()).has_table(table.name, schema=table.schema)


def test_a_new_attribute_widens_the_table_and_never_renames_a_column(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    analyst = login("user")
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    table = _table(app_db, ctx.workspace["id"], component)
    before = {
        c["name"] for c in inspect(app_db.connection()).get_columns(table.name, schema=table.schema)
    }

    # An attribute the library adds later takes a column named after it,
    # which the table has to grow to hold.
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("PreferredName", "VARCHAR", None, registry.CATALOG)],
    )
    staging.ensure_table(app_db, ctx.workspace["id"], component)
    app_db.commit()

    after = {
        c["name"] for c in inspect(app_db.connection()).get_columns(table.name, schema=table.schema)
    }
    assert after > before, "the table was widened"
    assert before <= after, "nothing was renamed or dropped"
    assert "PreferredName" in after

    # A flexfield does not widen anything: its slot was reserved when the
    # table was created, which is the point of reserving them.
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("PER_DFF_Alias", "VARCHAR", None, registry.POD)],
    )
    staging.ensure_table(app_db, ctx.workspace["id"], component)
    app_db.commit()
    assert {
        c["name"] for c in inspect(app_db.connection()).get_columns(table.name, schema=table.schema)
    } == after


def test_every_column_a_rule_can_read_exists_in_the_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The invariant the whole design is for: the DDL an author (and the AI
    assistant) reads describes the table that is really there.

    A subset, not an equality: a column is never dropped, so an attribute the
    workspace has stopped loading leaves its column behind. What must never
    happen is a rule naming a column that is not there.
    """
    from charlie.routers.runs import workspace_schema

    _transform(
        ctx,
        login("user"),
        maker,
        {"PersonName": [["LastName", "EffectiveStartDate"], ["Smith", "2024-01-31"]]},
    )
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    schema = workspace_schema(app_db, ctx.workspace["id"], component)
    table = _table(app_db, ctx.workspace["id"], component)
    present = {
        c["name"]: c
        for c in inspect(app_db.connection()).get_columns(table.name, schema=table.schema)
    }

    missing = [c.name for c in schema.staging.columns if c.name not in present]
    assert not missing, f"a rule could name {missing}, which the table has not got"


# ------------------------------------------------------------------- reads
def test_the_dat_is_built_from_the_table_not_the_spreadsheet(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Equivalence before removal: the .dat the table produces is the .dat the
    transformed .xlsx produced, so the swap changes nothing the pod sees."""
    analyst = login("user")
    _transform(
        ctx,
        analyst,
        maker,
        {"PersonName": [["LastName", "EffectiveStartDate"], ["Smith", "2024-01-31"]]},
    )
    app_db.expire_all()
    component = _component(app_db, "PersonName")

    headers, rows = tx.rows_from_xlsx(_transformed_bytes(app_db, ctx, component))
    from_file = tx.dat_lines(component.name, headers, rows, tx.dat_shape(component.name, []))
    from_table = analyst.get(f"{ctx.base}/components/{ctx.person}/dat").json()
    assert from_table["lines"] == from_file
    assert from_table["totalRecords"] == len(rows)


def _transformed_bytes(db: Session, ctx: Ctx, component: CatalogComponent) -> bytes:
    """The .xlsx the transform stored: still the analyst's download, no longer
    a source of data."""
    progress = db.get(ComponentProgress, (ctx.workspace["id"], component.id))
    assert progress is not None and progress.transformed_key
    return files.path_of(progress.transformed_key).read_bytes()


def test_a_superseded_workbook_leaves_nothing_to_validate_or_ship(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A new workbook means the staged rows were built from data that no
    longer stands. They go, so neither a run nor the .dat can use them."""
    analyst = login("user")
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Old"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    assert staging.completeness(app_db, ctx.workspace["id"], component) == ""

    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": [["LastName"], ["New"]]}),
        "w2.xlsx",
    )
    app_db.expire_all()

    assert "has not been transformed" in staging.completeness(
        app_db, ctx.workspace["id"], component
    )
    assert staging.read(app_db, ctx.workspace["id"], component) == ([], [])
    assert analyst.get(f"{ctx.base}/components/{ctx.person}/dat").status_code == 409
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate").status_code == 409


def test_the_rows_are_gone_when_the_workspace_is(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    _transform(ctx, login("user"), maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    table = _table(app_db, ctx.workspace["id"], component)
    assert inspect(app_db.connection()).has_table(table.name, schema=table.schema)

    admin = login("admin")
    assert admin.send("DELETE", f"/api/workspaces/{ctx.workspace['id']}").status_code == 204
    app_db.expire_all()
    assert not inspect(app_db.connection()).has_table(table.name, schema=table.schema)


# ------------------------------------------------------------- the backfill
def test_the_backfill_moves_the_banks_into_the_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """What a build before a0023 left behind: rows in the mapped banks and no
    table. Nobody should have to transform again for them."""
    analyst = login("user")
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Smith"], ["Jones"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")

    # Put it back the way a0017 held it: the rows in the banks, no table.
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    entries = {row.name: row for row in registry.live(app_db, ctx.workspace["id"], component.id)}
    staging.clear(app_db, ctx.workspace["id"], component.id)
    _write_mapped_banks(app_db, ctx, component, headers, rows, entries)
    app_db.commit()

    filled = staging.backfill(app_db)
    app_db.commit()
    assert filled == 1
    again_headers, again_rows = staging.read(app_db, ctx.workspace["id"], component)
    assert [r[again_headers.index("LastName")] for r in again_rows] == ["Smith", "Jones"]
    assert staging.completeness(app_db, ctx.workspace["id"], component) == ""


def _write_mapped_banks(
    db: Session,
    ctx: Ctx,
    component: CatalogComponent,
    headers: list[str],
    rows: list[list[str]],
    entries: dict[str, Any],
) -> None:
    """The mapped stage as a0017 wrote it, so the backfill has something to
    find: the typed value in each attribute's bank slot."""
    slots = customer_data.ensure_slots(db, component.id)
    by_name = {
        a.name: a.id
        for a in db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component.id)
        ).all()
    }
    book = db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.workspace_id == ctx.workspace["id"])
    ).first()
    assert book is not None
    # a0017's write replaced the slice, raw rows included: one generation.
    db.execute(delete(customer_data_rows).where(customer_data_rows.c.component_id == component.id))
    for index, row in enumerate(rows, start=1):
        values: dict[str, Any] = {}
        for header, cell in zip(headers, row, strict=False):
            attribute_id = by_name.get(header)
            if attribute_id is None:
                continue
            values[slots[attribute_id]] = customer_data.as_type(cell, entries[header].data_type)[0]
        db.execute(
            insert(customer_data_rows).values(
                workspace_id=ctx.workspace["id"],
                component_id=component.id,
                workbook_id=book.id,
                sheet_name=component.name,
                record_no=index,
                stage=MAPPED,
                loaded_at=utcnow(),
                unreadable={},
                **values,
            )
        )


# -------------------------------------------------------- PostgreSQL only
def test_the_sandbox_holds_nothing_on_the_workspaces_schema(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A run reads the rows without being granted them.

    The run creates a view over the table in its own schema, and a view checks
    privileges as its owner, so the sandbox role needs nothing here. That is
    what keeps one workspace out of another's rows: not the SQL gate, which
    sees table names and cannot see what `query_to_xml` reads, but the absence
    of any grant to abuse.
    """
    needs_postgres(app_db)
    _transform(ctx, login("user"), maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    table = _table(app_db, ctx.workspace["id"], component)

    assert not app_db.connection().scalar(
        text("SELECT has_schema_privilege(:role, :schema, 'USAGE')"),
        {"role": "charlie_sandbox", "schema": staging.schema_of(ctx.workspace["id"])},
    ), "the sandbox role must not reach a workspace's schema"
    assert not app_db.connection().scalar(
        text("SELECT has_table_privilege(:role, :table, 'SELECT')"),
        # Quoted: `has_table_privilege` parses this text as an identifier, so
        # an unquoted PersonName folds to personname and the lookup raises
        # "relation does not exist" before the assertion is ever reached.
        {"role": "charlie_sandbox", "table": f'"{table.schema}"."{table.name}"'},
    ), "nor the table in it"

    # And the run still works, over rows nothing copied.
    run = login("user").send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert run.status_code == 201, run.text
    assert run.json()["records"] == 1


def test_a_rule_reaching_for_another_workspace_is_refused_by_privilege(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The function families that take a query as text - `query_to_xml` and
    its relatives - bypass any check made on the table names in a rule. They
    are denylisted in `sql_check`, and this proves the denylist is not what
    the isolation rests on: run the query as the sandbox role does and it is
    refused for want of privilege."""
    needs_postgres(app_db)
    _transform(ctx, login("user"), maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    table = _table(app_db, ctx.workspace["id"], component)
    settings = get_settings()

    import psycopg

    from charlie.services.sandbox import SANDBOX_ROLE, _conninfo

    url = _conninfo(app_db.get_bind(), settings.sandbox_password)  # type: ignore[arg-type]
    with psycopg.connect(url, connect_timeout=10) as conn, conn.cursor() as cur:
        qualified = f'"{table.schema}"."{table.name}"'
        for statement in (
            f"SELECT * FROM {qualified}",  # noqa: S608
            f"SELECT query_to_xml('SELECT * FROM {qualified}', true, false, '')",  # noqa: S608
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                cur.execute(statement.encode())
            conn.rollback()
    assert SANDBOX_ROLE == "charlie_sandbox"


def test_a_rule_cannot_name_another_workspaces_table(ctx: Ctx, app_db: Session) -> None:
    """The gate that makes a standing grant safe, applied at run time and not
    only when a rule is saved."""
    from charlie.routers.runs import workspace_schema

    component = _component(app_db, "PersonName")
    # The workspace this asks about has to be one that exists: building the
    # schema writes the component's attributes down against it, and a
    # hard-coded id 1 is whatever the run before happened to leave behind.
    schema = workspace_schema(app_db, ctx.workspace["id"], component)
    verdict = rule_schema.verify("SELECT 1 FROM ws_999.stg_person_name", schema)
    assert not verdict.ok
    assert any("does not exist here" in error for error in verdict.errors)


def test_the_grid_says_which_column_a_flexfield_went_into(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A catalog attribute's column is named after it, so it tells you where
    it is. A flexfield's does not - it is in whichever slot was free - which
    is the one case the console has to say out loud."""
    analyst = login("user")
    _transform(ctx, analyst, maker, {"PersonName": [["LastName"], ["Smith"]]})
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("PER_INFO_DFF_Cost_Centre", "VARCHAR", None, registry.POD)],
    )
    app_db.commit()

    shown = analyst.get(f"{ctx.base}/components/{component.id}/attributes").json()
    catalog = next(a for a in shown if a["name"] == "LastName")
    assert catalog["column"] == "LastName" and catalog["flexfield"] is False

    flex = next(a for a in shown if a["name"] == "PER_INFO_DFF_Cost_Centre")
    assert flex["flexfield"] is True
    assert flex["column"] == "flex1"
    # It is not a catalog attribute, so nothing can address it by one's id.
    assert flex["id"] < 0
