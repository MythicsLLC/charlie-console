"""Customer data in `customer_data_rows`: which slot an attribute holds, and
landing a workbook's tabs into the banks.

Slots are sticky. An attribute is given the next free slot in its type's bank
the first time it is seen and keeps it for life, so adding an attribute to a
component later never renumbers the rows already landed.
"""

import logging
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session, sessionmaker

from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    CustomerWorkbook,
    WorkspaceComponent,
)
from charlie.models.base import utcnow
from charlie.models.customer_data import RAW, customer_data_rows
from charlie.services import banks, files, transform, workbook

log = logging.getLogger("charlie.customer_data")

QUEUED, LANDING, LANDED, FAILED = "Queued", "Landing", "Landed", "Failed"
# An unexpected error (a bug, not the file) waits this long before a retry,
# and fails the workbook once it has happened this many times (ADR 0008).
AFTER_A_CRASH = timedelta(minutes=1)
CRASHES_ALLOWED = 5


def enqueue(book: CustomerWorkbook, now: datetime) -> None:
    """Hand a freshly uploaded workbook to the worker. The request only ever
    does this: one tab holds up to workbook.MAX_ROWS rows, and no request may
    be held open for that (ADR 0008, as a0015 recorded for reports)."""
    book.status = QUEUED
    book.next_poll_at = now
    book.attempts = 0
    book.error = ""


def raw_slot(index: int) -> str:
    """The slot the *index*-th tab column lands in, 1-based. Raw landing is
    positional: the customer's seventh column is `attribute7`."""
    return banks.BANKS["VARCHAR"].slot(index)


def ensure_slots(db: Session, component_id: int) -> dict[int, str]:
    """Every attribute's bank slot, assigning any that have none. Raises
    banks.BankFull when a bank is exhausted, which is a migration's problem,
    never a silently dropped attribute."""
    attributes = list(
        db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id == component_id)
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        ).all()
    )
    taken = {a.column_name for a in attributes if a.column_name}
    changed = False
    for attribute in attributes:
        if not attribute.column_name:
            attribute.column_name = banks.assign(attribute.data_type, taken)
            taken.add(attribute.column_name)
            changed = True
    if changed:
        db.flush()
    return {a.id: a.column_name for a in attributes}


def claim_due(db: Session, now: datetime) -> CustomerWorkbook | None:
    """The workbook whose next tab is due. Only a current workbook is claimed:
    a re-upload supersedes one still landing."""
    query = (
        select(CustomerWorkbook)
        .where(
            CustomerWorkbook.status.in_([QUEUED, LANDING]),
            CustomerWorkbook.current,
            CustomerWorkbook.next_poll_at <= now,
        )
        .order_by(CustomerWorkbook.next_poll_at, CustomerWorkbook.id)
        .limit(1)
    )
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        query = query.with_for_update(skip_locked=True)
    return db.scalar(query)


def _next_component(db: Session, book: CustomerWorkbook) -> CatalogComponent | None:
    """The first component of this workbook's business object, in the
    workspace, that this workbook has not landed yet."""
    in_workspace = set(
        db.scalars(
            select(WorkspaceComponent.component_id).where(
                WorkspaceComponent.workspace_id == book.workspace_id
            )
        ).all()
    )
    components = db.scalars(
        select(CatalogComponent)
        .where(CatalogComponent.business_object_id == book.business_object_id)
        .order_by(CatalogComponent.position, CatalogComponent.id)
    ).all()
    for component in components:
        if component.id not in in_workspace:
            continue
        progress = db.get(ComponentProgress, (book.workspace_id, component.id))
        if progress is None or progress.landed_workbook_id != book.id:
            return component
    return None


def _progress(db: Session, workspace_id: int, component_id: int) -> ComponentProgress:
    progress = db.get(ComponentProgress, (workspace_id, component_id))
    if progress is None:
        progress = ComponentProgress(workspace_id=workspace_id, component_id=component_id)
        db.add(progress)
        db.flush()
    return progress


def land_tab(db: Session, book: CustomerWorkbook, component: CatalogComponent) -> int:
    """One tab's rows into the varchar banks, as the customer wrote them.
    Returns how many rows landed."""
    progress = _progress(db, book.workspace_id, component.id)
    # Written before the rows, so a tab that lands nothing is still done and
    # is not claimed again on the next pass.
    progress.landed_workbook_id = book.id
    progress.landed_at = utcnow()
    progress.land_notes = []
    progress.landed_rows = 0

    sheet = workbook.match_sheet(component.name, list(book.sheets))
    if sheet is None:
        progress.land_notes = [f"The workbook has no tab named {component.name}."]
        return 0

    db.execute(
        delete(customer_data_rows).where(
            customer_data_rows.c.workspace_id == book.workspace_id,
            customer_data_rows.c.component_id == component.id,
        )
    )
    name = str(sheet["name"])
    data = workbook.read_sheet(files.path_of(book.file_key).read_bytes(), name)
    # read_shapes drops blank header cells and read_sheet keeps them, so the
    # positions here follow read_sheet's own header list, never sheets[].columns.
    notes: list[str] = []
    long_cells = 0
    payload: list[dict[str, Any]] = []
    moment = utcnow()
    width = min(len(data.headers), banks.BANKS["VARCHAR"].count)
    for index, raw in enumerate(data.rows, start=1):
        record: dict[str, Any] = {
            "workspace_id": book.workspace_id,
            "component_id": component.id,
            "workbook_id": book.id,
            "sheet_name": name,
            "record_no": index,
            "stage": RAW,
            "loaded_at": moment,
        }
        for position, value in enumerate(raw[:width], start=1):
            text, _ = transform.format_value(value, "VARCHAR")
            if len(text) > banks.VARCHAR_LIMIT:
                long_cells += 1
                text = text[: banks.VARCHAR_LIMIT]
            record[raw_slot(position)] = text
        payload.append(record)

    if payload:
        db.execute(insert(customer_data_rows), payload)
    if long_cells:
        notes.append(
            f"{long_cells} value{'' if long_cells == 1 else 's'} were longer than "
            f"{banks.VARCHAR_LIMIT} characters and were shortened."
        )
    if len(data.headers) > banks.BANKS["VARCHAR"].count:
        notes.append(
            f"Only the first {banks.BANKS['VARCHAR'].count} columns of this tab were landed."
        )
    progress.land_notes = notes
    progress.landed_rows = len(payload)
    return len(payload)


def _crashed(maker: sessionmaker[Session], book_id: int, now: datetime) -> None:
    with maker() as db:
        book = db.get(CustomerWorkbook, book_id)
        if book is None:
            return
        book.attempts += 1
        if book.attempts > CRASHES_ALLOWED:
            book.status = FAILED
            book.error = "Mythics hit an unexpected error landing this workbook"
            book.next_poll_at = None
        else:
            book.next_poll_at = now + AFTER_A_CRASH
        db.commit()


def land_one(maker: sessionmaker[Session], now: datetime | None = None) -> bool:
    """One tab of one workbook per claim, committed on its own, so a restarted
    worker resumes mid-workbook and never lands a tab twice."""
    moment = now or utcnow()
    with maker() as db:
        book = claim_due(db, moment)
        if book is None:
            return False
        book_id = book.id
        try:
            component = _next_component(db, book)
            if component is None:
                book.status = LANDED
                book.next_poll_at = None
                db.commit()
                return True
            book.status = LANDING
            land_tab(db, book, component)
            book.next_poll_at = moment  # the next tab is due at once
            db.commit()
            return True
        except Exception:
            db.rollback()
            log.exception("customer data: landing workbook %s", book_id)
            _crashed(maker, book_id, moment)
            return True
