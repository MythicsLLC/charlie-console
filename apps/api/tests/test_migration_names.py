"""a0038: the names already in a database move with the code.

A workspace that had been transformed, and the rules written against it, were
named the old way - `ws_7.stg_person_name`, `person_number`. The migration
renames the table, its columns, the names recorded for them and the SQL and
reasons of every stored rule, in both directions, without touching a row of
customer data.

The round trip is what proves it: the suite's database is at head, so the test
goes back to a0037 - which is the old naming, applied to rows the new code
wrote - and forward again.
"""

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from alembic import command
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session, sessionmaker

from charlie import migrate
from charlie.models import CatalogComponent, WorkspaceAttribute, WorkspaceComponent
from charlie.services import customer_data, staging
from tests.conftest import PERSON_ROWS, Api, Ctx, upload, xlsx

pytestmark = pytest.mark.usefixtures("seeded")

RULE_SQL = (
    'SELECT line_number, "PersonNumber", "LastName"\nFROM "PersonName"\nWHERE "LastName" IS NULL'
)
RULE_REASON = "({PersonName.PersonNumber}) has no last name - {LastName}"
OLD_SQL = (
    "SELECT line_number, person_number, last_name\nFROM stg_person_name\nWHERE last_name IS NULL"
)
OLD_REASON = "({stg_person_name.person_number}) has no last name - {last_name}"


def _to(urls: dict[migrate.Tree, str], revision: str) -> None:
    config = migrate.config_for("app", urls["app"])
    if revision == "head":
        command.upgrade(config, revision)
    else:
        command.downgrade(config, revision)


@pytest.fixture
def at_head(urls: dict[migrate.Tree, str]) -> Iterator[None]:
    """The database back at head whatever this test did to it: `engines` is
    session-scoped, so a test left part-migrated would take the suite with it.
    """
    yield
    _to(urls, "head")


def _rows(db: Session, workspace_id: int, table: str, column: str) -> int:
    """How many rows the table holds, read by the names in question, so a
    rename that lost the rows cannot pass."""
    postgres = db.get_bind().dialect.name == "postgresql"
    named = f'"ws_{workspace_id}"."{table}"' if postgres else f'"ws_{workspace_id}__{table}"'
    return int(
        db.execute(text(f'SELECT count("{column}") FROM {named}')).scalar() or 0  # noqa: S608
    )


def _names(db: Session, workspace_id: int, component_id: int) -> set[str]:
    return set(
        db.scalars(
            select(WorkspaceAttribute.column_name).where(
                WorkspaceAttribute.workspace_id == workspace_id,
                WorkspaceAttribute.component_id == component_id,
            )
        ).all()
    )


def _table_name(db: Session, workspace_id: int, component_id: int) -> str:
    link = db.get(WorkspaceComponent, (workspace_id, component_id), populate_existing=True)
    assert link is not None
    return link.table_name


def _sql(db: Session, rule_id: int) -> tuple[str, str]:
    row = db.execute(text("SELECT sql, reason FROM rules WHERE id = :i"), {"i": rule_id}).one()
    return str(row[0]), str(row[1])


@pytest.mark.usefixtures("at_head")
def test_the_names_move_with_the_code_and_back(
    login: Callable[[str], Api],
    ctx: Ctx,
    app_db: Session,
    maker: sessionmaker[Session],
    urls: dict[migrate.Tree, str],
) -> None:
    admin, analyst = login("admin"), login("user")
    upload(
        analyst,
        f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook",
        xlsx({"PersonName": PERSON_ROWS}),
        "w.xlsx",
    )
    while customer_data.land_one(maker):
        pass
    assert analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform").status_code == 200

    rule: Any = admin.send(
        "POST",
        "/api/rules",
        {
            "name": "Last name present",
            "componentId": ctx.person,
            "sql": RULE_SQL,
            "reason": RULE_REASON,
        },
    ).json()
    app_db.commit()

    component = app_db.scalars(
        select(CatalogComponent).where(CatalogComponent.name == "PersonName")
    ).one()
    workspace_id = ctx.workspace["id"]
    assert _table_name(app_db, workspace_id, component.id) == "PersonName"
    assert {"PersonNumber", "LastName"} <= _names(app_db, workspace_id, component.id)
    staged = app_db.execute(
        select(func.count())
        .select_from(WorkspaceComponent)
        .where(WorkspaceComponent.staged_rows > 0)
    ).scalar()
    assert staged, "something was staged"
    held = _rows(app_db, workspace_id, "PersonName", "PersonNumber")
    assert held == len(PERSON_ROWS) - 1

    # ------------------------------------------------- back to the old names
    app_db.close()
    _to(urls, "a0037")
    assert _table_name(app_db, workspace_id, component.id) == "stg_person_name"
    assert {"person_number", "last_name"} <= _names(app_db, workspace_id, component.id)
    assert _rows(app_db, workspace_id, "stg_person_name", "person_number") == held
    assert _sql(app_db, rule["id"]) == (OLD_SQL, OLD_REASON)
    link = app_db.get(WorkspaceComponent, (workspace_id, component.id), populate_existing=True)
    assert link is not None and "last_name" in (link.staged_columns or [])

    # -------------------------------------------------------- and forward
    app_db.close()
    _to(urls, "head")
    assert _table_name(app_db, workspace_id, component.id) == "PersonName"
    assert {"PersonNumber", "LastName"} <= _names(app_db, workspace_id, component.id)
    assert _rows(app_db, workspace_id, "PersonName", "PersonNumber") == held
    assert _sql(app_db, rule["id"]) == (RULE_SQL, RULE_REASON)
    link = app_db.get(WorkspaceComponent, (workspace_id, component.id), populate_existing=True)
    assert link is not None and "LastName" in (link.staged_columns or [])

    # And still readable the way the .dat is built, which reads the rows by
    # the names on `staged_columns`: a rename that moved one and not the other
    # would come back with no rows at all.
    headers, rows = staging.read(app_db, workspace_id, component)
    assert len(rows) == held
    assert {"PersonNumber", "LastName"} <= set(headers)
