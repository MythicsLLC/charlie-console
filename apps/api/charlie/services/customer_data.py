"""Customer data in `customer_data_rows`: which slot an attribute holds, and
landing a workbook's tabs into the banks.

Slots are sticky. An attribute is given the next free slot in its type's bank
the first time it is seen and keeps it for life, so adding an attribute to a
component later never renumbers the rows already landed.
"""

import logging
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import delete, insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    CustomerWorkbook,
    WorkspaceComponent,
)
from charlie.models.base import utcnow
from charlie.models.customer_data import MAPPED, RAW, customer_data_rows
from charlie.services import banks, files, transform, workbook
from charlie.services.workbook import SheetData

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


def ensure_progress(db: Session, workspace_id: int, component_id: int) -> ComponentProgress:
    """The component's progress row, created if nothing has touched it yet.

    Two writers create it. The worker lands a tab (`land_tab`) while a request
    saves source keys or transforms (`routers/journey`), and both checked and
    then inserted, so for one component the loser of that race violated
    `pk_component_progress` and the request answered 500. The insert is tried
    inside a savepoint instead, and the loser takes the row the winner wrote.
    """
    progress = db.get(ComponentProgress, (workspace_id, component_id))
    if progress is not None:
        return progress
    try:
        with db.begin_nested():
            progress = ComponentProgress(
                workspace_id=workspace_id,
                component_id=component_id,
                source_keys=[],
                transform_notes=[],
            )
            db.add(progress)
            db.flush()
    except IntegrityError:
        # The other writer committed between the read above and this insert.
        # Only the savepoint is rolled back, so the caller's work survives.
        existing = db.get(ComponentProgress, (workspace_id, component_id), populate_existing=True)
        if existing is None:  # not the collision this expects
            raise
        return existing
    return progress


def land_tab(db: Session, book: CustomerWorkbook, component: CatalogComponent) -> int:
    """One tab's rows into the varchar banks, as the customer wrote them.
    Returns how many rows landed."""
    progress = ensure_progress(db, book.workspace_id, component.id)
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
    # read_sheet keeps blank header cells and read_shapes drops them. A column
    # with no header cannot be named, so transform could never match it and it
    # takes no slot: slots follow the named columns, in order, which is the
    # list raw_sheet reads back from sheets[].columns. The two must agree, or
    # every header after a gap is paired with the wrong value.
    named = [i for i, header in enumerate(data.headers) if header]
    notes: list[str] = []
    long_cells = 0
    payload: list[dict[str, Any]] = []
    moment = utcnow()
    keep = named[: banks.BANKS["VARCHAR"].count]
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
        for position, at in enumerate(keep, start=1):
            value = raw[at] if at < len(raw) else None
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
    if len(named) > banks.BANKS["VARCHAR"].count:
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


def _all_slot_names() -> list[str]:
    """Every slot in every bank. A transform writes them all, so a slot an
    attribute no longer fills is cleared rather than left stale."""
    return [name for bank in banks.BANKS.values() for name in bank.names()]


def _as_type(text: str, data_type: str) -> tuple[Any, bool]:
    """The HDL text as the bank's Python type, and whether it converted.

    An empty cell converts cleanly to None. Text that will not convert comes
    back as `(None, False)` so the caller can keep the text itself: a `date`
    column cannot hold "not a date", and an empty cell reads as clean, so
    dropping it would hide the value from validation entirely.
    """
    value = (text or "").strip()
    if not value:
        return None, True
    kind = (data_type or "").strip().upper()
    try:
        if kind == "NUMBER":
            return Decimal(value), True
        if kind == "DATE":
            return date.fromisoformat(value), True
        if kind == "TIMESTAMP":
            return datetime.fromisoformat(value), True
        if kind == "TIME":
            return time.fromisoformat(value), True
        if kind == "BLOB":
            return value.encode(), True
        if kind == "FLAG":
            return (value.upper(), True) if value.upper() in ("Y", "N") else (None, False)
    except (ValueError, InvalidOperation):
        return None, False
    return (value[: banks.VARCHAR_LIMIT] if kind in ("", "VARCHAR") else value), True


def raw_sheet(db: Session, workspace_id: int, component: CatalogComponent) -> SheetData | None:
    """The landed raw rows in the shape transform.transform takes, so that
    function keeps knowing nothing about files or the database."""
    where = (
        customer_data_rows.c.workspace_id == workspace_id,
        customer_data_rows.c.component_id == component.id,
        customer_data_rows.c.stage == RAW,
    )
    book_id = db.scalar(select(customer_data_rows.c.workbook_id).where(*where))
    if book_id is None:
        return None
    book = db.get(CustomerWorkbook, book_id)
    sheet = workbook.match_sheet(component.name, list(book.sheets)) if book else None
    if sheet is None:
        return None
    # The tab's own header list, as read_sheet returned it when the rows
    # landed: blank cells included, because the positions follow it.
    headers = [str(h) for h in sheet.get("columns", [])]
    rows = db.execute(
        select(customer_data_rows).where(*where).order_by(customer_data_rows.c.record_no)
    ).all()
    return SheetData(
        headers=headers,
        rows=[[getattr(r, raw_slot(i)) for i in range(1, len(headers) + 1)] for r in rows],
    )


def write_mapped(
    db: Session,
    workspace_id: int,
    component: CatalogComponent,
    result: transform.Result,
) -> int:
    """The transformed rows into the bank each attribute's type belongs to,
    replacing whatever this component had.

    Replacing, rather than updating each landed row in place: landing is
    queued to the worker (`enqueue`, `land_one`) while the transform endpoint
    runs in the request, so the two happen in either order. An UPDATE by
    `record_no` matched nothing for a row that had not landed yet and the
    zero rowcount was discarded, which left the mapped set short — and the
    worker committing partway through this loop left it short by a different
    number each time. `routers/runs.validate` fell back to the transformed
    file only when the mapped set was empty, so a partial one was staged as
    though it were whole: one CI run reported 2 of 6 records, its retry 4.
    It now also falls back on a set shorter than the transform wrote.
    """
    slots = ensure_slots(db, component.id)
    attributes = {
        a.name: a
        for a in db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component.id)
        ).all()
    }
    book = db.scalar(
        select(CustomerWorkbook).where(
            CustomerWorkbook.workspace_id == workspace_id,
            CustomerWorkbook.business_object_id == component.business_object_id,
            CustomerWorkbook.current,
        )
    )
    if book is None:  # nothing to attribute the rows to; the caller has one
        return 0
    sheet = workbook.match_sheet(component.name, list(book.sheets))
    sheet_name = str(sheet["name"]) if sheet else component.name
    blank: dict[str, Any] = dict.fromkeys(_all_slot_names())
    moment = utcnow()
    payload: list[dict[str, Any]] = []
    for index, row in enumerate(result.rows, start=1):
        values = dict(blank)
        # The text of each cell its bank could not hold, by slot, so
        # validation still sees what the customer wrote.
        unreadable: dict[str, str] = {}
        for header, cell in zip(result.headers, row, strict=False):
            attribute = attributes.get(header)
            if attribute is None:
                continue
            slot = slots[attribute.id]
            values[slot], ok = _as_type(cell, attribute.data_type)
            if not ok:
                unreadable[slot] = cell
        payload.append(
            {
                "workspace_id": workspace_id,
                "component_id": component.id,
                "workbook_id": book.id,
                "sheet_name": sheet_name,
                "record_no": index,
                "stage": MAPPED,
                "loaded_at": moment,
                "unreadable": unreadable,
                **values,
            }
        )

    db.execute(
        delete(customer_data_rows).where(
            customer_data_rows.c.workspace_id == workspace_id,
            customer_data_rows.c.component_id == component.id,
        )
    )
    if payload:
        db.execute(insert(customer_data_rows), payload)
    return len(payload)


def mapped_rows(
    db: Session, workspace_id: int, component_id: int
) -> tuple[list[str], list[list[str]]]:
    """The mapped rows as HDL text, in the shape transform.rows_from_xlsx
    returns, so validation.stage does not change."""
    attributes = list(
        db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id == component_id)
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        ).all()
    )
    slots = ensure_slots(db, component_id)
    found = db.execute(
        select(customer_data_rows)
        .where(
            customer_data_rows.c.workspace_id == workspace_id,
            customer_data_rows.c.component_id == component_id,
            customer_data_rows.c.stage == MAPPED,
        )
        .order_by(customer_data_rows.c.record_no)
    ).all()
    rows = [
        [
            # The text that would not convert, where there was one: a typed
            # bank holds NULL for it, and NULL reads back as a clean empty
            # cell, which is not what the customer's file says.
            (row.unreadable or {}).get(
                slots[a.id], transform.format_value(getattr(row, slots[a.id]), a.data_type)[0]
            )
            for a in attributes
        ]
        for row in found
    ]
    return [a.name for a in attributes], rows


def clear_landing(db: Session, workspace_id: int, component_ids: list[int]) -> None:
    """Forget what a previous workbook landed for these components, rows and
    all. Called when a new workbook is uploaded: until the worker reaches a
    tab, the rows still in the table belong to the workbook that was just
    superseded, and a validate run would check them and report them as
    current."""
    if not component_ids:
        return
    db.execute(
        delete(customer_data_rows).where(
            customer_data_rows.c.workspace_id == workspace_id,
            customer_data_rows.c.component_id.in_(component_ids),
        )
    )
    for progress in db.scalars(
        select(ComponentProgress).where(
            ComponentProgress.workspace_id == workspace_id,
            ComponentProgress.component_id.in_(component_ids),
        )
    ).all():
        progress.landed_workbook_id = None
        progress.landed_rows = 0
        progress.landed_at = None
        progress.land_notes = []
