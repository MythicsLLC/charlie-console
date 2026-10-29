"""The two events that take the customer's records out of the database, and
the configuration that has to survive both of them.

One event is here in full - a workbook uploaded into a business object. The
other is the end of a load, which is the push engine's last step and is
tested where the rest of the push is (`test_push_engine`); what both share is
`charlie.services.wipe`, so what this file pins down about one holds for the
other.

The third case is the one that must *not* wipe: a change to the source keys
invalidates the transform, and a transform that no longer stands is not a
reason to destroy anything.
"""

from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from sqlalchemy import func, inspect, select
from sqlalchemy.orm import Session, sessionmaker

from charlie.config import get_settings
from charlie.models import (
    AttributeOverride,
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    Run,
    RunResult,
    WorkspaceAttribute,
    WorkspaceComponent,
)
from charlie.models.customer_data import customer_data_rows
from charlie.services import customer_data, registry, staging
from tests.conftest import PERSON_ROWS, Api, Ctx, upload, worker_workbook, xlsx

pytestmark = pytest.mark.usefixtures("seeded")


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


def _component(db: Session, name: str) -> CatalogComponent:
    found = db.scalars(select(CatalogComponent).where(CatalogComponent.name == name)).first()
    assert found is not None
    return found


def _columns(db: Session, workspace_id: int, component: CatalogComponent) -> set[str]:
    """The staging table's columns as they physically stand."""
    link = db.get(WorkspaceComponent, (workspace_id, component.id))
    assert link is not None and link.table_name
    table = staging.table_of(
        workspace_id,
        link.table_name,
        registry.live(db, workspace_id, component.id),
        postgres=db.get_bind().dialect.name == "postgresql",
    )
    found = inspect(db.connection()).get_columns(table.name, schema=table.schema)
    return {column["name"] for column in found}


def _landed(db: Session, workspace_id: int, component_id: int) -> int:
    return (
        db.scalar(
            select(func.count())
            .select_from(customer_data_rows)
            .where(
                customer_data_rows.c.workspace_id == workspace_id,
                customer_data_rows.c.component_id == component_id,
            )
        )
        or 0
    )


def _loaded(ctx: Ctx, analyst: Api, maker: sessionmaker[Session], book: bytes) -> None:
    """A workbook landed and PersonName transformed: rows in both tables."""
    upload(analyst, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", book, "w.xlsx")
    while customer_data.land_one(maker):
        pass
    sent = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert sent.status_code == 200, sent.text


# ------------------------------------------- a workbook into a business object
def test_a_new_workbook_takes_the_old_records_out_of_the_database(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    analyst = login("user")
    _loaded(ctx, analyst, maker, worker_workbook())
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    assert _landed(app_db, ctx.workspace["id"], ctx.person) == 2
    assert staging.count(app_db, ctx.workspace["id"], component) == 2

    # The second upload. Its own rows have not landed yet - the worker has not
    # run - so what is in the tables at this point is the superseded file's.
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "again.xlsx",
    )
    app_db.expire_all()
    assert _landed(app_db, ctx.workspace["id"], ctx.person) == 0
    assert staging.count(app_db, ctx.workspace["id"], component) == 0
    progress = app_db.get(ComponentProgress, (ctx.workspace["id"], ctx.person))
    assert progress is not None
    assert (progress.transformed_at, progress.transformed_key) == (None, "")
    assert progress.landed_rows == 0 and progress.landed_workbook_id is None


def test_a_wipe_keeps_every_decision_the_workspace_has_made(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """The point of the whole thing: the records go, the setup stays.

    An attribute this workspace stopped loading, a flexfield column that only
    this customer's pod reports, and the column it was given all have to read
    exactly the same afterwards - otherwise every upload would mean setting
    the workspace up again.
    """
    admin, analyst = login("admin"), login("user")
    component = _component(app_db, "PersonName")

    # An attribute decision: First Name is not loaded in this workspace.
    first = app_db.scalars(
        select(ComponentAttribute).where(
            ComponentAttribute.component_id == component.id,
            ComponentAttribute.name == "FirstName",
        )
    ).first()
    assert first is not None
    off = admin.send(
        "PATCH",
        f"{ctx.base}/components/{ctx.person}/attributes/{first.id}",
        {"field": "included", "value": False},
    )
    assert off.status_code == 200, off.text

    _loaded(ctx, analyst, maker, worker_workbook())
    app_db.expire_all()
    assert staging.count(app_db, ctx.workspace["id"], component) == 2

    # A column with no catalog attribute behind it, taken after the rows were
    # staged. A transform gives back a slot nothing is using; a wipe does not
    # touch the shape at all, which is what this is here to say.
    flex = registry.ensure(
        app_db,
        ctx.workspace["id"],
        component.id,
        [registry.Wanted("PER_INFO_DFF_Cost_Centre", "VARCHAR", None, registry.POD)],
    )
    segment = next(row for row in flex if row.name == "PER_INFO_DFF_Cost_Centre")
    slot = segment.column_name
    app_db.commit()

    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "again.xlsx",
    )
    app_db.expire_all()

    # The records went.
    assert staging.count(app_db, ctx.workspace["id"], component) == 0
    # Nothing else did.
    override = app_db.get(AttributeOverride, (ctx.workspace["id"], first.id))
    assert override is not None and override.included is False
    live = {row.name: row for row in registry.live(app_db, ctx.workspace["id"], component.id)}
    assert "PER_INFO_DFF_Cost_Centre" in live
    assert live["PER_INFO_DFF_Cost_Centre"].column_name == slot
    assert live["PER_INFO_DFF_Cost_Centre"].attribute_id is None
    kept = app_db.scalars(
        select(WorkspaceAttribute).where(
            WorkspaceAttribute.workspace_id == ctx.workspace["id"],
            WorkspaceAttribute.component_id == component.id,
        )
    ).all()
    assert kept, "the workspace's columns are not the customer's data"
    # And the table still has the column the flexfield lives in, so the next
    # workbook lands into the shape this workspace already agreed on.
    columns = _columns(app_db, ctx.workspace["id"], component)
    assert slot in columns and "last_name" in columns


def test_a_wipe_empties_the_records_a_validation_quoted(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """A failed check keeps the rows it flagged as evidence. They are the
    customer's records, so they go; the run itself is history and stays."""
    analyst = login("user")
    _loaded(ctx, analyst, maker, worker_workbook())
    run = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/validate")
    assert run.status_code == 201, run.text
    app_db.expire_all()
    run_id = run.json()["id"]
    # Put evidence on it by hand: which checks flag anything depends on the
    # seeded rules, and what is being tested is that evidence does not
    # survive a wipe, whatever put it there.
    result = app_db.scalars(select(RunResult).where(RunResult.run_id == run_id)).first()
    assert result is not None
    result.sample = [["100023", "Whitfield"]]
    result.reasons = ["LastName 'Whitfield' is not in the lookup"]
    result.flagged = [2]
    result.excluded = [2]
    app_db.commit()

    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        worker_workbook(),
        "again.xlsx",
    )
    app_db.expire_all()
    kept = app_db.get(Run, run_id)
    assert kept is not None, "the run is history and stays"
    assert kept.executed_by == "user" and kept.findings == run.json()["findings"]
    emptied = app_db.scalars(select(RunResult).where(RunResult.run_id == run_id)).all()
    assert all(not r.sample and not r.reasons and not r.flagged and not r.excluded for r in emptied)


# ------------------------------------------------- what must not wipe anything
def test_changing_the_source_keys_keeps_the_rows_and_only_unstamps_them(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """There are two events that destroy customer data and this is not one.

    The rows have to be built again from the keys that changed, which the next
    transform does by replacing them. Until then they are unstamped: no run
    will touch them and no .dat will be built from them, which is what the
    deleting used to be for.
    """
    analyst = login("user")
    _loaded(ctx, analyst, maker, worker_workbook())
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    assert staging.count(app_db, ctx.workspace["id"], component) == 2

    changed = analyst.send(
        "PATCH",
        f"{ctx.base}/components/{ctx.person}/progress",
        {"sourceKeys": [{"key": "PersonNumber", "value": "{Iterator}"}]},
    )
    assert changed.status_code == 200, changed.text
    app_db.expire_all()

    # Still there.
    assert staging.count(app_db, ctx.workspace["id"], component) == 2
    assert _landed(app_db, ctx.workspace["id"], ctx.person) == 2
    # And not trusted by anything.
    assert "has not been transformed" in staging.completeness(
        app_db, ctx.workspace["id"], component
    )
    headers, rows = staging.read(app_db, ctx.workspace["id"], component)
    assert (headers, rows) == ([], [])
    assert analyst.get(f"{ctx.base}/components/{ctx.person}/dat").status_code == 409

    # The next transform fills them again rather than adding to them.
    again = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert again.status_code == 200, again.text
    app_db.expire_all()
    assert staging.count(app_db, ctx.workspace["id"], component) == 2
    assert staging.completeness(app_db, ctx.workspace["id"], component) == ""


def test_setting_an_attribute_wipes_nothing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """Configuration is not data. Turning an attribute off changes what the
    next transform writes and nothing about what is already written."""
    admin, analyst = login("admin"), login("user")
    _loaded(ctx, analyst, maker, xlsx({"PersonName": PERSON_ROWS}))
    app_db.expire_all()
    component = _component(app_db, "PersonName")
    before = staging.count(app_db, ctx.workspace["id"], component)

    attribute = app_db.scalars(
        select(ComponentAttribute).where(
            ComponentAttribute.component_id == component.id,
            ComponentAttribute.name == "FirstName",
        )
    ).first()
    assert attribute is not None
    patched = admin.send(
        "PATCH",
        f"{ctx.base}/components/{ctx.person}/attributes/{attribute.id}",
        {"field": "included", "value": False},
    )
    assert patched.status_code == 200, patched.text
    app_db.expire_all()
    assert staging.count(app_db, ctx.workspace["id"], component) == before
    assert _landed(app_db, ctx.workspace["id"], ctx.person) == 2
