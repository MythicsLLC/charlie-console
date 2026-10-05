# Customer Data Table Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A component's customer records live in the database in real typed columns, landed per workbook tab, from the moment the Customer Data workbook is uploaded.

**Architecture:** One shared physical table, `customer_data_rows`, whose columns are generic attribute banks — one bank per Oracle Fusion Cloud datatype (`attribute1..500` varchar, `attribute_number1..50`, `attribute_date1..50`, and so on). Each attribute is handed a sticky bank slot recorded on `ComponentAttribute.column_name`. The upload request only enqueues; the worker lands each tab's rows raw, committing per tab. Transform overwrites each row's banks in place with mapped, typed values; validation then reads the table instead of re-parsing the transformed .xlsx.

**Tech Stack:** Python 3.12, FastAPI, SQLAlchemy 2.0 (Core for the wide table, ORM elsewhere), Alembic, PostgreSQL in production and SQLite in tests, pytest, openpyxl, uv.

**Spec:** `docs/superpowers/specs/2026-10-05-customer-data-table-design.md`

## Global Constraints

- Migration `a0017`, revises `a0016`. Additive per `docs/PRODUCTION_PLAN.md` §9: every new column nullable or defaulted, so the build one release back still runs on this schema.
- `downgrade()` must work. `tests/conftest.py` runs `migrate.downgrade()` then `migrate.upgrade()` once per session, so a broken downgrade fails the whole suite.
- Tests run on **SQLite** by default (PostgreSQL only when `TEST_DATABASE_URL` is set). Use `sa.LargeBinary` not `BYTEA`, `sa.DateTime(timezone=True)` not `TIMESTAMPTZ`, and `op.batch_alter_table` for every `ALTER`.
- `ruff` line-length 100, target `py312`, lint set `E,F,W,I,B,UP,S,SIM,RUF`. `mypy` **strict** over the `charlie` package.
- Alembic versions are excluded from ruff (`extend-exclude = ["migrations/*/versions"]`), so migration files are not lint-gated — but they are still type-checked by nothing, so keep them plain.
- `pytest` `addopts` includes `--cov-fail-under=80`. Pass `--no-cov` when running a single test, or the run reports failure on coverage alone.
- A migration must not depend on application code that may move. `a0014` copies the helper it needs into the migration file and says so; `a0017` copies the bank table the same way.
- UI-visible copy says **Mythics**, never "charlie"; internal identifiers stay `charlie`.
- Commands run from `apps/api`: `uv run pytest`, `uv run ruff check .`, `uv run mypy`.

## Review Focus

Five input classes the spec implies but does not pin, most likely to bite first:

1. **A header row with a blank cell in the middle.** `workbook.read_shapes` drops blanks (`[h for h in headers if h]`) while `workbook.read_sheet` keeps them, so `CustomerWorkbook.sheets[].columns` and the positional raw banks disagree about which column is seventh. Landing must record the header list it actually used. → Task 4, Step 9.
2. **A cell longer than 240 characters.** The varchar bank is `varchar(240)`; PostgreSQL raises on overflow where SQLite silently accepts, so the bug only appears in production. Landing must truncate to 240 and note it. → Task 4, Step 11.
3. **An attribute with an empty or unrecognised `data_type`.** Seed data carries `VARCHAR|DATE|NUMBER`, but `ComponentAttribute.data_type` is a free `String(20)`. An unknown type must land in the varchar bank, never raise. → Task 2, Step 7.
4. **A workbook re-uploaded while its predecessor is still landing.** The old workbook's rows must not appear in the new workbook's slice, and the worker must not keep landing a workbook that is no longer `current`. → Task 4, Step 13.
5. **A tab with exactly 500 columns.** `workbook.MAX_COLUMNS` is 500 and the bank is 500 wide; the 500th column must land in `attribute500` with no off-by-one and no `BankFull`. → Task 2, Step 9.

---

### Task 1: The table, the banks, and the migration

**Files:**
- Create: `apps/api/charlie/services/banks.py`
- Create: `apps/api/charlie/models/customer_data.py`
- Create: `apps/api/migrations/app/versions/a0017_customer_data.py`
- Modify: `apps/api/charlie/models/journey.py` (new columns on three models)
- Modify: `apps/api/charlie/models/__init__.py` (export)
- Test: `apps/api/tests/test_customer_data.py` (create)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `banks.Bank` (frozen dataclass: `prefix: str`, `count: int`, `sql_type: str`, methods `slot(index: int) -> str` and `names() -> list[str]`); `banks.BANKS: dict[str, Bank]` keyed by Fusion type name; `banks.VARCHAR_LIMIT = 240`; `models.customer_data.customer_data_rows` (a SQLAlchemy Core `Table`); `models.customer_data.RAW = "raw"` and `MAPPED = "mapped"`; new ORM columns `ComponentAttribute.column_name`, `CustomerWorkbook.status/next_poll_at/attempts/error`, `ComponentProgress.landed_rows/landed_at/land_notes/landed_workbook_id`.

> **Deviation from the spec, deliberate:** the spec lists three new `component_progress` columns; this plan adds a fourth, `landed_workbook_id`. Without it the worker cannot tell "this tab landed for *this* workbook" from "this tab landed for the one before", and a tab that matches no sheet (0 rows) would be claimed forever. It is nullable, so it stays additive.

- [ ] **Step 1: Write the failing test for the bank table**

Create `apps/api/tests/test_customer_data.py`:

```python
"""Customer data landed in `customer_data_rows`: the banks, the slots, the
worker that fills them, and reading them back for a validation run."""

from charlie.services import banks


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
    from charlie.services import workbook

    # A tab that passes upload validation can always land.
    assert banks.BANKS["VARCHAR"].count == workbook.MAX_COLUMNS
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov`
Expected: FAIL with `ModuleNotFoundError: No module named 'charlie.services.banks'`

- [ ] **Step 3: Write `banks.py`**

Create `apps/api/charlie/services/banks.py`:

```python
"""The attribute banks of `customer_data_rows`, and which slot an attribute takes.

A component's attributes are generic columns in one shared table: one bank per
datatype Oracle Fusion Cloud uses, so a NUMBER attribute lands in a numeric
column and a DATE in a date column. An attribute keeps its slot for life
(`ComponentAttribute.column_name`), so adding an attribute later takes the next
free slot and rows written by an earlier build still read correctly.

The migration that creates the table carries its own copy of this layout, the
way a0014 does, so the migration stays fixed if this moves.
"""

from collections.abc import Collection
from dataclasses import dataclass

VARCHAR_LIMIT = 240


@dataclass(frozen=True)
class Bank:
    """One run of same-typed columns: `attribute_date1` .. `attribute_date50`."""

    prefix: str
    count: int
    sql_type: str  # PostgreSQL type as rule authors see it, e.g. varchar(240)

    def slot(self, index: int) -> str:
        """1-based: `Bank("attribute_date", ...).slot(2)` is `attribute_date2`."""
        return f"{self.prefix}{index}"

    def names(self) -> list[str]:
        return [self.slot(i) for i in range(1, self.count + 1)]


# VARCHAR is 500 wide because workbook.MAX_COLUMNS is 500: a tab that passes
# upload validation can always land, so no bank becomes a new ceiling.
BANKS: dict[str, Bank] = {
    "VARCHAR": Bank("attribute", 500, f"varchar({VARCHAR_LIMIT})"),
    "TEXT": Bank("attribute_text", 10, "text"),
    "CLOB": Bank("attribute_clob", 5, "text"),
    "NUMBER": Bank("attribute_number", 50, "numeric"),
    "DATE": Bank("attribute_date", 50, "date"),
    "TIMESTAMP": Bank("attribute_timestamp", 20, "timestamptz"),
    "TIME": Bank("attribute_time", 10, "time"),
    "FLAG": Bank("attribute_flag", 20, "varchar(1)"),
    "BLOB": Bank("attribute_blob", 5, "bytea"),
}

DEFAULT = "VARCHAR"


class BankFull(Exception):
    """A component has more attributes of one type than that bank holds."""


def bank_for(data_type: str) -> Bank:
    """The bank an attribute of this Fusion type lives in. An empty or
    unrecognised type goes to varchar rather than failing a load."""
    return BANKS.get((data_type or "").strip().upper(), BANKS[DEFAULT])


def assign(data_type: str, taken: Collection[str]) -> str:
    """The next free slot in this type's bank."""
    bank = bank_for(data_type)
    for name in bank.names():
        if name not in taken:
            return name
    raise BankFull(
        f"This component already uses all {bank.count} {bank.prefix} slots; "
        f"widen the bank in a migration"
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov`
Expected: PASS (3 tests)

- [ ] **Step 5: Write the failing test for the Core table**

Append to `apps/api/tests/test_customer_data.py`:

```python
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
```

- [ ] **Step 6: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov`
Expected: FAIL with `ModuleNotFoundError: No module named 'charlie.models.customer_data'`

- [ ] **Step 7: Write the Core table**

Create `apps/api/charlie/models/customer_data.py`:

```python
"""`customer_data_rows`: the customer's own records, one row per record per
component, held in the generic attribute banks of `charlie.services.banks`.

A Core table, not an ORM class, for two reasons: there are 670 bank columns,
which no one wants as 670 `mapped_column` declarations; and landing one tab
inserts up to `workbook.MAX_ROWS` rows at once, which is an executemany over
Core, not a list of ORM instances.
"""

from collections.abc import Callable
from typing import Any

from sqlalchemy import (
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Table,
    Text,
    Time,
    UniqueConstraint,
)
from sqlalchemy.types import TypeEngine

from charlie.models.base import AppBase, utcnow
from charlie.services.banks import BANKS, VARCHAR_LIMIT

# `stage`: raw as landed from the tab, mapped once transform has rewritten the
# banks in place.
RAW = "raw"
MAPPED = "mapped"

BUILDERS: dict[str, Callable[[], TypeEngine[Any]]] = {
    f"varchar({VARCHAR_LIMIT})": lambda: String(VARCHAR_LIMIT),
    "varchar(1)": lambda: String(1),
    "text": Text,
    "numeric": Numeric,
    "date": Date,
    "timestamptz": lambda: DateTime(timezone=True),
    "time": Time,
    "bytea": LargeBinary,
}


def bank_columns() -> list[Column[Any]]:
    return [
        Column(name, BUILDERS[bank.sql_type](), nullable=True)
        for bank in BANKS.values()
        for name in bank.names()
    ]


customer_data_rows = Table(
    "customer_data_rows",
    AppBase.metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "workspace_id",
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column(
        "component_id",
        ForeignKey("catalog_components.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column(
        "workbook_id",
        ForeignKey("customer_workbooks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    ),
    Column("sheet_name", String(120), nullable=False, default=""),
    Column("record_no", Integer, nullable=False),
    Column("stage", String(10), nullable=False, default=RAW),
    Column("loaded_at", DateTime(timezone=True), nullable=False, default=utcnow),
    *bank_columns(),
    UniqueConstraint("workspace_id", "component_id", "record_no"),
    Index("ix_customer_data_rows_slice", "workspace_id", "component_id"),
)
```

Add `Index` to the import list from `sqlalchemy`.

- [ ] **Step 8: Run the tests to verify they pass**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov`
Expected: PASS (5 tests)

- [ ] **Step 9: Add the new ORM columns**

In `apps/api/charlie/models/journey.py`, add to `ComponentAttribute` after `transformation`:

```python
    # The bank slot in customer_data_rows this attribute occupies:
    # "attribute7", "attribute_date2". Assigned once when the attribute is
    # created and never reused, so rows written by an earlier build still read
    # correctly. "" for attributes created before a0017.
    column_name: Mapped[str] = mapped_column(String(30), default="")
```

Add to `CustomerWorkbook` after `current`:

```python
    # The landing queue (ADR 0008). "" for workbooks uploaded before a0017,
    # whose rows were never in the database; re-uploading lands them.
    status: Mapped[str] = mapped_column(String(20), default="")
    next_poll_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str] = mapped_column(Text, default="")
```

Add to `ComponentProgress` after `transform_notes`:

```python
    # What landed for this component, and from which workbook: a tab that
    # matched no sheet lands 0 rows, so the workbook id is what tells the
    # worker this tab is done rather than never claimed.
    landed_workbook_id: Mapped[int | None] = mapped_column(
        ForeignKey("customer_workbooks.id", ondelete="SET NULL")
    )
    landed_rows: Mapped[int] = mapped_column(Integer, default=0)
    landed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Warnings from the last landing, e.g. a tab with no matching sheet.
    land_notes: Mapped[list[Any]] = mapped_column(Json, default=list)
```

In `apps/api/charlie/models/__init__.py`, import the Core table so every Alembic tree sees it in `AppBase.metadata`:

```python
from charlie.models.customer_data import MAPPED, RAW, customer_data_rows
```

and add `"customer_data_rows"`, `"RAW"`, `"MAPPED"` to `__all__` if that file declares one.

- [ ] **Step 10: Write the migration**

Create `apps/api/migrations/app/versions/a0017_customer_data.py`:

```python
"""customer_data_rows: the customer's records in generic attribute banks

Customer records only existed inside a validation run's throwaway schema, so
nothing could query them between runs and every run re-parsed the .xlsx. They
now land in one table whose columns are generic banks, one per datatype Oracle
Fusion Cloud uses, filled per workbook tab by the worker.

The bank layout is copied here, as a0014 copies the helper it needs, so this
migration stays fixed even when charlie.services.banks moves.

Additive (plan §9): every new column is nullable or defaulted and the build one
release back ignores all of it, so it still runs on this schema.

Revision ID: a0017
Revises: a0016
Create Date: 2026-10-05 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a0017"
down_revision: str | Sequence[str] | None = "a0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# (prefix, how many, the column type) -- the layout of charlie.services.banks.
BANKS = (
    ("attribute", 500, lambda: sa.String(240)),
    ("attribute_text", 10, sa.Text),
    ("attribute_clob", 5, sa.Text),
    ("attribute_number", 50, sa.Numeric),
    ("attribute_date", 50, sa.Date),
    ("attribute_timestamp", 20, lambda: sa.DateTime(timezone=True)),
    ("attribute_time", 10, sa.Time),
    ("attribute_flag", 20, lambda: sa.String(1)),
    ("attribute_blob", 5, sa.LargeBinary),
)


def _bank_columns():
    return [
        sa.Column(f"{prefix}{index}", build(), nullable=True)
        for prefix, count, build in BANKS
        for index in range(1, count + 1)
    ]


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "customer_data_rows",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("component_id", sa.Integer(), nullable=False),
        sa.Column("workbook_id", sa.Integer(), nullable=False),
        sa.Column("sheet_name", sa.String(length=120), nullable=False),
        sa.Column("record_no", sa.Integer(), nullable=False),
        sa.Column("stage", sa.String(length=10), nullable=False),
        sa.Column("loaded_at", sa.DateTime(timezone=True), nullable=False),
        *_bank_columns(),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_customer_data_rows_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["component_id"],
            ["catalog_components.id"],
            name=op.f("fk_customer_data_rows_component_id_catalog_components"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workbook_id"],
            ["customer_workbooks.id"],
            name=op.f("fk_customer_data_rows_workbook_id_customer_workbooks"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_data_rows")),
        sa.UniqueConstraint(
            "workspace_id",
            "component_id",
            "record_no",
            name=op.f("uq_customer_data_rows_workspace_id"),
        ),
    )
    op.create_index(
        op.f("ix_customer_data_rows_workbook_id"), "customer_data_rows", ["workbook_id"]
    )
    op.create_index(
        "ix_customer_data_rows_slice", "customer_data_rows", ["workspace_id", "component_id"]
    )

    with op.batch_alter_table("component_attributes", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("column_name", sa.String(length=30), nullable=False, server_default="")
        )

    with op.batch_alter_table("customer_workbooks", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("status", sa.String(length=20), nullable=False, server_default="")
        )
        batch_op.add_column(sa.Column("next_poll_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(
            sa.Column("attempts", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(sa.Column("error", sa.Text(), nullable=False, server_default=""))
    # The worker's landing queue reads this on every pass.
    op.create_index(
        op.f("ix_customer_workbooks_next_poll_at"), "customer_workbooks", ["next_poll_at"]
    )

    with op.batch_alter_table("component_progress", schema=None) as batch_op:
        batch_op.add_column(sa.Column("landed_workbook_id", sa.Integer(), nullable=True))
        batch_op.add_column(
            sa.Column("landed_rows", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(sa.Column("landed_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(
            sa.Column("land_notes", Json, nullable=False, server_default=sa.text("'[]'"))
        )
        batch_op.create_foreign_key(
            batch_op.f("fk_component_progress_landed_workbook_id_customer_workbooks"),
            "customer_workbooks",
            ["landed_workbook_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("component_progress", schema=None) as batch_op:
        batch_op.drop_constraint(
            batch_op.f("fk_component_progress_landed_workbook_id_customer_workbooks"),
            type_="foreignkey",
        )
        batch_op.drop_column("land_notes")
        batch_op.drop_column("landed_at")
        batch_op.drop_column("landed_rows")
        batch_op.drop_column("landed_workbook_id")
    op.drop_index(op.f("ix_customer_workbooks_next_poll_at"), table_name="customer_workbooks")
    with op.batch_alter_table("customer_workbooks", schema=None) as batch_op:
        batch_op.drop_column("error")
        batch_op.drop_column("attempts")
        batch_op.drop_column("next_poll_at")
        batch_op.drop_column("status")
    with op.batch_alter_table("component_attributes", schema=None) as batch_op:
        batch_op.drop_column("column_name")
    op.drop_index("ix_customer_data_rows_slice", table_name="customer_data_rows")
    op.drop_index(op.f("ix_customer_data_rows_workbook_id"), table_name="customer_data_rows")
    op.drop_table("customer_data_rows")
```

- [ ] **Step 11: Write the failing test that the migration applies and round-trips every type**

Append to `apps/api/tests/test_customer_data.py`:

```python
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
            attribute_blob1=b"\x00\x01",
        )
    )
    app_db.commit()

    row = app_db.execute(select(customer_data_rows)).one()
    assert row.attribute1 == "Smith"
    assert Decimal(str(row.attribute_number1)) == rate  # not rounded to 2 places
    assert row.attribute_date1 == date(2024, 1, 31)
    assert row.attribute_time1 == time(9, 30)
    assert row.attribute_flag1 == "Y"  # not coerced to a boolean
    assert row.attribute_blob1 == b"\x00\x01"
```

Add the imports this test needs at the top of the file:

```python
from datetime import UTC, date, datetime, time
from decimal import Decimal

from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent, CustomerWorkbook, Workspace
from charlie.models.base import utcnow
from charlie.models.customer_data import RAW, customer_data_rows
```

- [ ] **Step 12: Run it to verify it fails, then passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov`
Expected before the migration is picked up: FAIL with `no such table: customer_data_rows`. The `engines` fixture runs `migrate.downgrade()` then `migrate.upgrade()`, which proves both directions of `a0017`.
Expected after: PASS (6 tests)

- [ ] **Step 13: Run the whole suite, the linter and the type checker**

Run: `cd apps/api && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green. The full suite is what proves `downgrade()` works and that the 670-column table did not break any existing fixture.

- [ ] **Step 14: Commit**

```bash
git add apps/api/charlie/services/banks.py apps/api/charlie/models/customer_data.py \
  apps/api/charlie/models/journey.py apps/api/charlie/models/__init__.py \
  apps/api/migrations/app/versions/a0017_customer_data.py apps/api/tests/test_customer_data.py
git commit -m "feat(journey): a table of attribute banks for customer data

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 2: Sticky slot assignment

**Files:**
- Create: `apps/api/charlie/services/customer_data.py`
- Test: `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `banks.assign(data_type, taken) -> str`, `banks.BankFull`, `banks.bank_for`.
- Produces: `customer_data.ensure_slots(db: Session, component_id: int) -> dict[int, str]` — attribute id to slot name, assigning and flushing any that are missing; `customer_data.raw_slot(index: int) -> str` — the slot for the *index*-th tab column, 1-based.

- [ ] **Step 1: Write the failing test**

Append to `apps/api/tests/test_customer_data.py`:

```python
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
    for attr in attrs:
        prefix = banks.bank_for(attr.data_type).prefix
        assert slots[attr.id].startswith(prefix)
    assert len(set(slots.values())) == len(slots)  # no slot shared


def test_a_slot_is_sticky_when_an_attribute_is_added(app_db: Session, seeded: None) -> None:
    component = _component_named(app_db, "PersonName")
    before = customer_data.ensure_slots(app_db, component.id)
    app_db.add(
        ComponentAttribute(
            component_id=component.id,
            name="NewOne",
            position=99,
            data_type="VARCHAR",
        )
    )
    app_db.flush()
    after = customer_data.ensure_slots(app_db, component.id)
    for attribute_id, slot in before.items():
        assert after[attribute_id] == slot  # nothing renumbered
    assert len(after) == len(before) + 1
```

Add a helper near the top of the test file:

```python
def _component_named(db: Session, name: str) -> CatalogComponent:
    component = db.scalars(
        select(CatalogComponent).where(CatalogComponent.name == name)
    ).first()
    assert component is not None, f"seed has no component {name}"
    return component
```

and the imports `from charlie.models import ComponentAttribute` and `from charlie.services import banks, customer_data`.

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k slot -v --no-cov`
Expected: FAIL with `ImportError: cannot import name 'customer_data'`

- [ ] **Step 3: Write the minimal implementation**

Create `apps/api/charlie/services/customer_data.py`:

```python
"""Customer data in `customer_data_rows`: which slot an attribute holds, and
landing a workbook's tabs into the banks.

Slots are sticky. An attribute is given the next free slot in its type's bank
the first time it is seen and keeps it for life, so adding an attribute to a
component later never renumbers the rows already landed.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import ComponentAttribute
from charlie.services import banks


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
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k slot -v --no-cov`
Expected: PASS

- [ ] **Step 5: Write the failing test for bank exhaustion**

```python
def test_an_exhausted_bank_raises_rather_than_dropping_an_attribute(
    app_db: Session, seeded: None
) -> None:
    component = _component_named(app_db, "Department")
    full = banks.BANKS["BLOB"].count
    for index in range(full + 1):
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
```

- [ ] **Step 6: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k exhaust -v --no-cov`
Expected: PASS — `banks.assign` already raises. This test pins the behaviour so a later refactor cannot turn it into a dropped attribute.

- [ ] **Step 7: Write the failing test for an unknown data type** *(Review Focus 3)*

```python
def test_an_unknown_data_type_lands_in_the_varchar_bank(
    app_db: Session, seeded: None
) -> None:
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
            select(ComponentAttribute).where(
                ComponentAttribute.component_id == component.id
            )
        ).all()
    }
    varchar_slots = set(banks.BANKS["VARCHAR"].names())
    assert by_name["Odd"] in varchar_slots
    assert by_name["Blank"] in varchar_slots
```

- [ ] **Step 8: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k unknown -v --no-cov`
Expected: PASS

- [ ] **Step 9: Write the failing test for the 500th column** *(Review Focus 5)*

```python
def test_the_last_tab_column_has_a_slot(app_db: Session) -> None:
    """workbook.MAX_COLUMNS columns must all land: no off-by-one at the end."""
    from charlie.services import workbook

    assert customer_data.raw_slot(1) == "attribute1"
    assert customer_data.raw_slot(workbook.MAX_COLUMNS) == f"attribute{workbook.MAX_COLUMNS}"
    assert customer_data.raw_slot(workbook.MAX_COLUMNS) in banks.BANKS["VARCHAR"].names()
```

- [ ] **Step 10: Run it, then run the full suite**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green

- [ ] **Step 11: Commit**

```bash
git add apps/api/charlie/services/customer_data.py apps/api/tests/test_customer_data.py
git commit -m "feat(journey): an attribute keeps its bank slot for life

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 3: Nine Fusion types everywhere a type is read

**Files:**
- Modify: `apps/api/charlie/services/rule_schema.py:53` (`TYPE_MAP`)
- Modify: `apps/api/charlie/services/transform.py:49` (`format_value`)
- Modify: `apps/api/charlie/services/sandbox.py:78` (`_sa_type`)
- Test: `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `banks.BANKS` (the type names and their PostgreSQL types — `TYPE_MAP` is derived from it so the two can never drift).
- Produces: `rule_schema.TYPE_MAP` covering all nine Fusion types; `transform.format_value(value, data_type) -> tuple[str, bool]` handling `TIMESTAMP`, `TIME`, `NUMBER` and `FLAG` as well as `DATE`.

- [ ] **Step 1: Write the failing test**

```python
def test_every_bank_type_has_a_rule_schema_type() -> None:
    """A rule author sees the same type the column really is."""
    from charlie.services import rule_schema

    for name, bank in banks.BANKS.items():
        assert rule_schema.TYPE_MAP[name] == bank.sql_type


def test_the_staging_table_types_a_timestamp_attribute() -> None:
    from charlie.services import rule_schema

    table = rule_schema.staging_table(
        "PersonName",
        [rule_schema.AttrShape("UpdatedOn", "TIMESTAMP", False, False)],
    )
    column = next(c for c in table.columns if c.attribute == "UpdatedOn")
    assert column.type == "timestamptz"
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k type -v --no-cov`
Expected: FAIL with `KeyError: 'TEXT'`, and the staging column typed `varchar(240)`

- [ ] **Step 3: Derive `TYPE_MAP` from the banks**

In `apps/api/charlie/services/rule_schema.py`, replace line 53:

```python
# Derived from the banks, so the type a rule author sees is the type the
# column in customer_data_rows really has.
TYPE_MAP = {name: bank.sql_type for name, bank in banks.BANKS.items()}
```

and add `from charlie.services import banks` to the imports. Update the `Column.data_type` comment on line 27 from `VARCHAR | DATE | NUMBER` to `one of charlie.services.banks.BANKS`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k type -v --no-cov`
Expected: PASS

- [ ] **Step 5: Write the failing test for the new types in `format_value`**

```python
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
    from charlie.services import transform

    assert transform.format_value(value, data_type) == (expected, ok)
```

Add `from typing import Any` to the test imports.

- [ ] **Step 6: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k format_value -v --no-cov`
Expected: FAIL — `format_value` only special-cases `DATE`

- [ ] **Step 7: Widen `format_value`**

In `apps/api/charlie/services/transform.py`, add the formats and branches. Insert after `DATE_FORMATS`:

```python
TIME_FORMATS = ("%H:%M:%S", "%H:%M", "%I:%M %p")
STAMP_FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d")
# Fusion has no boolean: HDL ships Y/N, so that is what is stored and sent.
TRUE = {"y", "yes", "true", "t", "1"}
FALSE = {"n", "no", "false", "f", "0"}
```

and in `format_value`, after the existing `DATE` block:

```python
    if data_type == "TIMESTAMP":
        if isinstance(value, datetime):
            return value.isoformat(sep=" "), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in STAMP_FORMATS:
            try:
                return datetime.strptime(text, fmt).isoformat(sep=" "), True
            except ValueError:
                continue
        return text, False
    if data_type == "TIME":
        if isinstance(value, datetime):
            return value.time().isoformat(), True
        if isinstance(value, time):
            return value.isoformat(), True
        text = str(value).strip()
        if not text:
            return "", True
        for fmt in TIME_FORMATS:
            try:
                return datetime.strptime(text, fmt).time().isoformat(), True
            except ValueError:
                continue
        return text, False
    if data_type == "NUMBER":
        text = str(value).strip().replace(",", "")
        if not text:
            return "", True
        try:
            return format(Decimal(text).normalize(), "f"), True
        except InvalidOperation:
            return str(value).strip(), False
    if data_type == "FLAG":
        text = str(value).strip().lower()
        if not text:
            return "", True
        if text in TRUE:
            return "Y", True
        if text in FALSE:
            return "N", True
        return str(value).strip(), False
```

Add `time` to the `datetime` import and `from decimal import Decimal, InvalidOperation`.

Note: `Decimal("1.50").normalize()` is `1.5`, so the `(Decimal("1.50"), "NUMBER", "1.50", True)` case needs `format(Decimal(text), "f")` without `normalize()` for a value that already carries its scale. Use `format(Decimal(text), "f")` and drop `normalize()`; the test above is the arbiter.

- [ ] **Step 8: Run the tests to verify they pass**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k format_value -v --no-cov`
Expected: PASS (13 parametrised cases)

- [ ] **Step 9: Teach the sandbox the new types**

In `apps/api/charlie/services/sandbox.py`, replace `_sa_type`:

```python
def _sa_type(sql_type: str) -> TypeEngine[Any]:
    if sql_type.startswith("numeric"):
        return Numeric()
    types: dict[str, TypeEngine[Any]] = {
        "integer": Integer(),
        "date": Date(),
        "boolean": Boolean(),
        "timestamptz": DateTime(timezone=True),
        "time": Time(),
        "bytea": LargeBinary(),
    }
    return types.get(sql_type, Text())
```

Add `DateTime`, `Time` and `LargeBinary` to the `sqlalchemy` imports.

- [ ] **Step 10: Write the failing test for the sandbox, then run it**

```python
def test_the_sandbox_builds_a_timestamp_column() -> None:
    import sqlalchemy as sa

    from charlie.services import sandbox

    assert isinstance(sandbox._sa_type("timestamptz"), sa.DateTime)
    assert isinstance(sandbox._sa_type("time"), sa.Time)
    assert isinstance(sandbox._sa_type("bytea"), sa.LargeBinary)
```

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -v --no-cov && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green. Watch `test_runs.py` and `test_rules.py` here: widening `TYPE_MAP` changes the schema text shown to rule authors, and any test asserting on that text needs updating in this commit.

- [ ] **Step 11: Commit**

```bash
git add apps/api/charlie/services/rule_schema.py apps/api/charlie/services/transform.py \
  apps/api/charlie/services/sandbox.py apps/api/tests/test_customer_data.py
git commit -m "feat(journey): the nine Fusion Cloud datatypes, read end to end

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 4: Raw landing on the worker

**Files:**
- Modify: `apps/api/charlie/services/customer_data.py` (landing)
- Modify: `apps/api/charlie/workers/__init__.py` (`landing_once`, `run_once`)
- Modify: `apps/api/charlie/routers/journey.py:336-360` (enqueue on upload)
- Test: `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `customer_data.ensure_slots`, `customer_data.raw_slot`, `banks.VARCHAR_LIMIT`, `workbook.match_sheet(component, sheets)`, `workbook.read_sheet(data, sheet_name) -> SheetData`, `files.load_bytes(key) -> bytes` (confirm the exact reader name in `services/files.py` before writing this task; use whatever `routers/journey.py` already calls to read a stored workbook).
- Produces: `customer_data.land_one(maker: sessionmaker[Session], now: datetime | None = None) -> bool` — lands one tab, returns whether it did any work; `customer_data.enqueue(book: CustomerWorkbook, now: datetime) -> None`; `workers.landing_once(maker, now=None) -> int`; `CustomerWorkbook.status` values `"Queued"`, `"Landing"`, `"Landed"`, `"Failed"`.

- [ ] **Step 1: Write the failing test that upload enqueues and lands nothing yet**

```python
def test_uploading_a_workbook_queues_it_for_landing(
    api: Api, login: None, app_db: Session
) -> None:
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={"file": ("Worker.xlsx", _workbook({"PersonName": (["LegislationCode"], [["US"]])}), XLSX)},
    )
    book = app_db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.current)
    ).one()
    assert book.status == "Queued"
    assert book.next_poll_at is not None
    # Nothing lands in the request: that is the worker's job.
    assert app_db.scalar(select(func.count()).select_from(customer_data_rows)) == 0
```

Reuse the `_workbook` .xlsx builder and the `api` / `login` fixtures already in `tests/test_journey.py`; move `_workbook` into `tests/conftest.py` if it is file-local, so both suites share one builder.

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k queues -v --no-cov`
Expected: FAIL — `book.status` is `""`

- [ ] **Step 3: Enqueue on upload**

In `apps/api/charlie/services/customer_data.py`:

```python
QUEUED, LANDING, LANDED, FAILED = "Queued", "Landing", "Landed", "Failed"
AFTER_A_CRASH = timedelta(minutes=1)
CRASHES_ALLOWED = 5


def enqueue(book: CustomerWorkbook, now: datetime) -> None:
    """Hand a freshly uploaded workbook to the worker. The request only ever
    does this: a tab holds up to workbook.MAX_ROWS rows, and no request may be
    held open for that (ADR 0008, as a0015 recorded for reports)."""
    book.status = QUEUED
    book.next_poll_at = now
    book.attempts = 0
    book.error = ""
```

In `apps/api/charlie/routers/journey.py`, inside `upload_workbook`, replace the bare `db.add(CustomerWorkbook(...))` with a bound name and enqueue it:

```python
    book = CustomerWorkbook(
        workspace_id=workspace.id,
        business_object_id=bo.id,
        file_name=name,
        file_key=stored.key,
        size=stored.size,
        sha256=stored.sha256,
        sheets=[s.as_json() for s in sheets],
        uploaded_by=user.username,
    )
    customer_data.enqueue(book, utcnow())
    db.add(book)
```

Import `customer_data` and `utcnow`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k queues -v --no-cov`
Expected: PASS

- [ ] **Step 5: Write the failing test for landing one tab**

```python
def test_the_worker_lands_a_tab_into_the_varchar_banks(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={
            "file": (
                "Worker.xlsx",
                _workbook(
                    {"PersonName": (["LegislationCode", "LastName"], [["US", "Smith"], ["GB", "Jones"]])}
                ),
                XLSX,
            )
        },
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

    progress = app_db.get(ComponentProgress, (workspace.id, component.id))
    assert progress is not None
    assert progress.landed_rows == 2
    assert progress.landed_at is not None
```

A `maker` fixture (a `sessionmaker` bound to the test engine) may not exist yet; add it to `tests/conftest.py` alongside the `app_db` fixture if not:

```python
@pytest.fixture
def maker(engines: dict[migrate.Tree, Engine]) -> sessionmaker[Session]:
    return sessionmaker(bind=engines["app"], expire_on_commit=False)
```

- [ ] **Step 6: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k lands_a_tab -v --no-cov`
Expected: FAIL with `AttributeError: module 'charlie.services.customer_data' has no attribute 'land_one'`

- [ ] **Step 7: Write the landing implementation**

Append to `apps/api/charlie/services/customer_data.py`:

```python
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
    progress.landed_workbook_id = book.id
    progress.landed_at = utcnow()
    progress.land_notes = []
    progress.landed_rows = 0

    sheet = workbook.match_sheet(component.name, book.sheets)
    if sheet is None:
        progress.land_notes = [f"The workbook has no tab named {component.name}."]
        return 0

    db.execute(
        delete(customer_data_rows).where(
            customer_data_rows.c.workspace_id == book.workspace_id,
            customer_data_rows.c.component_id == component.id,
        )
    )
    data = workbook.read_sheet(files.load_bytes(book.file_key), str(sheet["name"]))
    # read_shapes drops blank header cells and read_sheet keeps them, so the
    # headers used here are recorded with the rows rather than inferred later.
    notes: list[str] = []
    long_cells = 0
    payload: list[dict[str, Any]] = []
    moment = utcnow()
    for index, raw in enumerate(data.rows, start=1):
        record: dict[str, Any] = {
            "workspace_id": book.workspace_id,
            "component_id": component.id,
            "workbook_id": book.id,
            "sheet_name": str(sheet["name"]),
            "record_no": index,
            "stage": RAW,
            "loaded_at": moment,
        }
        for position, value in enumerate(raw[: len(data.headers)], start=1):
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
    if len(data.headers) > banks.BANKS['VARCHAR'].count:
        notes.append("Only the first 500 columns of this tab were landed.")
    progress.land_notes = notes
    progress.landed_rows = len(payload)
    return len(payload)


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
```

Imports this needs at the top of the file: `logging`, `from datetime import datetime, timedelta`, `from typing import Any`, `from sqlalchemy import delete, insert, select`, `from sqlalchemy.orm import Session, sessionmaker`, `from charlie.models import CatalogComponent, ComponentProgress, CustomerWorkbook, WorkspaceComponent`, `from charlie.models.base import utcnow`, `from charlie.models.customer_data import RAW, customer_data_rows`, `from charlie.services import banks, files, transform, workbook`, and `log = logging.getLogger("charlie.customer_data")`.

- [ ] **Step 8: Run the test to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k lands_a_tab -v --no-cov`
Expected: PASS

- [ ] **Step 9: Write the failing test for a blank header cell** *(Review Focus 1)*

```python
def test_a_blank_header_cell_does_not_shift_the_columns(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """read_shapes drops blank headers and read_sheet keeps them, so landing
    must use read_sheet's own header list, not sheets[].columns."""
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={
            "file": (
                "Worker.xlsx",
                _workbook({"PersonName": (["LegislationCode", "", "LastName"], [["US", "", "Smith"]])}),
                XLSX,
            )
        },
    )
    customer_data.land_one(maker)
    component = _component_named(app_db, "PersonName")
    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    # The third column is attribute3, not attribute2: positions follow the tab.
    assert row.attribute1 == "US"
    assert row.attribute3 == "Smith"
```

- [ ] **Step 10: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k blank_header -v --no-cov`
Expected: PASS — `land_tab` enumerates `data.headers` from `read_sheet`. If it fails, the implementation is reading `book.sheets` for positions; fix it to use `data.headers`.

- [ ] **Step 11: Write the failing test for an over-long cell** *(Review Focus 2)*

```python
def test_a_cell_longer_than_the_bank_is_shortened_not_rejected(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    """varchar(240) raises on overflow in PostgreSQL and accepts silently in
    SQLite, so the shortening is done in Python where both agree."""
    long = "x" * 500
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={"file": ("Worker.xlsx", _workbook({"PersonName": (["LastName"], [[long]])}), XLSX)},
    )
    customer_data.land_one(maker)
    component = _component_named(app_db, "PersonName")
    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    assert len(row.attribute1) == banks.VARCHAR_LIMIT
    progress = app_db.get(ComponentProgress, (workspace.id, component.id))
    assert progress is not None
    assert any("shortened" in str(n) for n in progress.land_notes)
```

- [ ] **Step 12: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k shortened -v --no-cov`
Expected: PASS

- [ ] **Step 13: Write the failing test for a re-upload mid-landing** *(Review Focus 4)*

```python
def test_a_re_upload_supersedes_a_workbook_still_landing(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    workspace, bo = _worker_bo(app_db)
    url = f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook"
    api.post(url, files={"file": ("a.xlsx", _workbook({"PersonName": (["LastName"], [["Old"]])}), XLSX)})
    api.post(url, files={"file": ("b.xlsx", _workbook({"PersonName": (["LastName"], [["New"]])}), XLSX)})

    # Land until the queue is empty: only the current workbook is ever claimed.
    while customer_data.land_one(maker):
        pass

    component = _component_named(app_db, "PersonName")
    rows = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).all()
    assert [r.attribute1 for r in rows] == ["New"]
    current = app_db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.current)
    ).one()
    assert current.status == "Landed"
    superseded = app_db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.current.is_(False))
    ).all()
    assert all(b.status in {"Queued", "Landing"} for b in superseded)  # never claimed again
```

- [ ] **Step 14: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k supersedes -v --no-cov`
Expected: PASS — `claim_due` filters on `CustomerWorkbook.current`

- [ ] **Step 15: Write the failing test that a restart does not land a tab twice**

The spec requires this: landing commits per tab, so a worker killed mid-workbook must resume, not repeat.

```python
def test_landing_resumes_without_landing_a_tab_twice(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={
            "file": (
                "Worker.xlsx",
                _workbook(
                    {
                        "PersonName": (["LastName"], [["Smith"]]),
                        "Work Relationship": (["LegalEmployer"], [["ACME"]]),
                    }
                ),
                XLSX,
            )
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
    assert passes <= 4  # two tabs, plus the pass that marks it Landed
    book = app_db.scalars(select(CustomerWorkbook).where(CustomerWorkbook.current)).one()
    assert book.status == "Landed"
    assert book.next_poll_at is None  # nothing left to claim
```

- [ ] **Step 16: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k resumes -v --no-cov`
Expected: PASS. If `total` is 4, `land_tab` is not deleting the component's existing rows or `_next_component` is re-claiming a landed tab — check that `landed_workbook_id` is written before the rows are inserted.

- [ ] **Step 17: Wire the queue into the worker**

In `apps/api/charlie/workers/__init__.py`, add:

```python
def landing_once(maker: sessionmaker[Session], now: datetime | None = None) -> int:
    """Lands one tab of one Customer Data workbook. One per pass: a tab is up
    to workbook.MAX_ROWS rows, so there is nothing to gain by staying in here."""
    try:
        return 1 if customer_data.land_one(maker, now) else 0
    except Exception:
        # land_one already reschedules the workbook it was landing; this only
        # catches a failure to reach the database at all.
        log.exception("customer data: unexpected error")
        return 0
```

and include it in `run_once`:

```python
    return (
        push_once(maker, settings, connect, now)
        + reports_once(maker, settings, dial, now)
        + landing_once(maker, now)
    )
```

Import `customer_data`, and extend the module docstring's queue list with `customer_workbooks`.

- [ ] **Step 18: Write the failing test that the worker loop lands, then run everything**

```python
def test_run_once_lands_a_queued_workbook(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session], settings: Settings
) -> None:
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={"file": ("a.xlsx", _workbook({"PersonName": (["LastName"], [["Smith"]])}), XLSX)},
    )
    assert workers.run_once(maker, settings) >= 1
    assert app_db.scalar(select(func.count()).select_from(customer_data_rows)) == 1
```

Run: `cd apps/api && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green

- [ ] **Step 19: Commit**

```bash
git add apps/api/charlie/services/customer_data.py apps/api/charlie/workers/__init__.py \
  apps/api/charlie/routers/journey.py apps/api/tests/test_customer_data.py apps/api/tests/conftest.py
git commit -m "feat(journey): the worker lands a workbook a tab at a time

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 5: Transform writes the mapped banks in place

**Files:**
- Modify: `apps/api/charlie/services/customer_data.py` (read raw, write mapped)
- Modify: `apps/api/charlie/routers/journey.py` (the transform endpoint)
- Test: `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `customer_data.ensure_slots`, `transform.transform(component, attributes, sheet, source_keys) -> transform.Result`, `workbook.SheetData`.
- Produces: `customer_data.raw_sheet(db, workspace_id, component_id) -> workbook.SheetData | None` — the landed raw rows in the shape `transform.transform` already takes; `customer_data.write_mapped(db, workspace_id, component, result: transform.Result) -> int`.

- [ ] **Step 1: Write the failing test**

```python
def test_transform_overwrites_the_banks_in_place_with_typed_values(
    app_db: Session, seeded: None, maker: sessionmaker[Session]
) -> None:
    """One generation: the mapped values replace the raw ones, in the bank
    each attribute's type belongs to."""
    workspace, component, book = _landed(app_db, maker, {"EffectiveStartDate": "2024-01-31"})
    slots = customer_data.ensure_slots(app_db, component.id)
    result = transform.Result(
        headers=["EffectiveStartDate"], rows=[["2024-01-31"]], notes=[]
    )
    assert customer_data.write_mapped(app_db, workspace.id, component, result) == 1
    app_db.commit()

    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    attribute = app_db.scalars(
        select(ComponentAttribute).where(
            ComponentAttribute.component_id == component.id,
            ComponentAttribute.name == "EffectiveStartDate",
        )
    ).one()
    assert slots[attribute.id].startswith("attribute_date")
    assert getattr(row, slots[attribute.id]) == date(2024, 1, 31)
    assert row.stage == MAPPED
    assert row.attribute1 is None  # the raw value is gone: one generation
```

Write `_landed(db, maker, cells)` as a helper in the test file: it creates a current `CustomerWorkbook` with one sheet whose header is each key of `cells`, lands it with `customer_data.land_one(maker)`, and returns `(workspace, component, book)`.

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k overwrites -v --no-cov`
Expected: FAIL with `AttributeError: ... has no attribute 'write_mapped'`

- [ ] **Step 3: Write the minimal implementation**

Append to `apps/api/charlie/services/customer_data.py`:

```python
BANK_PREFIXES = tuple(bank.prefix for bank in banks.BANKS.values())


def raw_sheet(db: Session, workspace_id: int, component_id: int) -> workbook.SheetData | None:
    """The landed raw rows in the shape transform.transform takes, so that
    function keeps knowing nothing about files or the database."""
    book_id = db.scalar(
        select(customer_data_rows.c.workbook_id).where(
            customer_data_rows.c.workspace_id == workspace_id,
            customer_data_rows.c.component_id == component_id,
            customer_data_rows.c.stage == RAW,
        )
    )
    if book_id is None:
        return None
    book = db.get(CustomerWorkbook, book_id)
    if book is None:
        return None
    sheet = workbook.match_sheet(
        db.get(CatalogComponent, component_id).name,  # type: ignore[union-attr]
        book.sheets,
    )
    headers = [str(h) for h in (sheet or {}).get("columns", [])]
    width = len(headers)
    rows = db.execute(
        select(customer_data_rows)
        .where(
            customer_data_rows.c.workspace_id == workspace_id,
            customer_data_rows.c.component_id == component_id,
            customer_data_rows.c.stage == RAW,
        )
        .order_by(customer_data_rows.c.record_no)
    ).all()
    return workbook.SheetData(
        headers=headers,
        rows=[[getattr(r, raw_slot(i)) for i in range(1, width + 1)] for r in rows],
    )


def write_mapped(
    db: Session,
    workspace_id: int,
    component: CatalogComponent,
    result: "transform.Result",
) -> int:
    """The transformed rows into the bank each attribute's type belongs to,
    overwriting the raw values in place."""
    slots = ensure_slots(db, component.id)
    attributes = {
        a.name: a
        for a in db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component.id)
        ).all()
    }
    blank = {name: None for name in _all_slot_names()}
    written = 0
    for index, row in enumerate(result.rows, start=1):
        values: dict[str, Any] = dict(blank)
        for header, cell in zip(result.headers, row, strict=False):
            attribute = attributes.get(header)
            if attribute is None:
                continue
            values[slots[attribute.id]] = _as_type(cell, attribute.data_type)
        done = db.execute(
            update(customer_data_rows)
            .where(
                customer_data_rows.c.workspace_id == workspace_id,
                customer_data_rows.c.component_id == component.id,
                customer_data_rows.c.record_no == index,
            )
            .values(stage=MAPPED, **values)
        )
        written += done.rowcount or 0
    return written
```

The two helpers `write_mapped` calls, in the same module:

```python
def _all_slot_names() -> list[str]:
    """Every slot in every bank. A re-transform writes them all, so a slot an
    attribute no longer fills is cleared rather than left stale."""
    return [name for bank in banks.BANKS.values() for name in bank.names()]


def _as_type(text: str, data_type: str) -> Any:
    """The HDL text as the bank's Python type. None when it is empty or will
    not convert: one bad date does not fail the load."""
    value = (text or "").strip()
    if not value:
        return None
    kind = (data_type or "").strip().upper()
    try:
        if kind == "NUMBER":
            return Decimal(value)
        if kind == "DATE":
            return date.fromisoformat(value)
        if kind == "TIMESTAMP":
            return datetime.fromisoformat(value)
        if kind == "TIME":
            return time.fromisoformat(value)
        if kind == "BLOB":
            return value.encode()
        if kind == "FLAG":
            return value[:1].upper()
    except (ValueError, InvalidOperation):
        return None
    return value[: banks.VARCHAR_LIMIT] if kind in ("", "VARCHAR") else value
```

Add to this module's imports: `update` from `sqlalchemy`, `MAPPED` from `charlie.models.customer_data`, `from datetime import date, datetime, time, timedelta`, and `from decimal import Decimal, InvalidOperation`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k overwrites -v --no-cov`
Expected: PASS

- [ ] **Step 5: Write the failing test for an unreadable cell**

```python
def test_a_cell_that_will_not_convert_lands_null_and_is_noted(
    app_db: Session, seeded: None, maker: sessionmaker[Session]
) -> None:
    """One bad date does not fail the load."""
    workspace, component, _ = _landed(app_db, maker, {"EffectiveStartDate": "not a date"})
    result = transform.Result(
        headers=["EffectiveStartDate"],
        rows=[["not a date"]],
        notes=["1 value in EffectiveStartDate could not be read as a date."],
    )
    customer_data.write_mapped(app_db, workspace.id, component, result)
    app_db.commit()
    slots = customer_data.ensure_slots(app_db, component.id)
    attribute = app_db.scalars(
        select(ComponentAttribute).where(
            ComponentAttribute.component_id == component.id,
            ComponentAttribute.name == "EffectiveStartDate",
        )
    ).one()
    row = app_db.execute(
        select(customer_data_rows).where(customer_data_rows.c.component_id == component.id)
    ).one()
    assert getattr(row, slots[attribute.id]) is None
```

- [ ] **Step 6: Run it to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k will_not_convert -v --no-cov`
Expected: PASS

- [ ] **Step 7: Point the transform endpoint at the landed rows**

In `apps/api/charlie/routers/journey.py`, in the transform handler, read the sheet from the table and fall back to the stored file when the raw rows have already been overwritten by an earlier transform:

```python
    sheet = customer_data.raw_sheet(db, workspace.id, component.id)
    if sheet is None:
        sheet = workbook.read_sheet(files.load_bytes(book.file_key), str(matched["name"]))
    result = tx.transform(component.name, attrs, sheet, progress.source_keys)
    customer_data.write_mapped(db, workspace.id, component, result)
```

Keep the existing write of the transformed .xlsx: step 9 and the download still use it, and Task 6 is what moves validation off it.

- [ ] **Step 8: Run the whole suite**

Run: `cd apps/api && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green. `test_journey.py`'s transform tests are the regression guard here — they must pass untouched.

- [ ] **Step 9: Commit**

```bash
git add apps/api/charlie/services/customer_data.py apps/api/charlie/routers/journey.py \
  apps/api/tests/test_customer_data.py
git commit -m "feat(journey): transform types the banks in place

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 6: Validation reads the table

**Files:**
- Modify: `apps/api/charlie/services/customer_data.py` (`mapped_rows`)
- Modify: `apps/api/charlie/routers/runs.py:144`
- Test: `apps/api/tests/test_runs.py` (extend), `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `customer_data.ensure_slots`, `transform.format_value`, `validation.stage(schema, headers, rows, load_id) -> validation.Staging`.
- Produces: `customer_data.mapped_rows(db, workspace_id, component_id) -> tuple[list[str], list[list[str]]]` — attribute names and cells as HDL text, exactly the shape `tx.rows_from_xlsx` returns, so `validation.stage` is untouched.

- [ ] **Step 1: Write the failing test**

```python
def test_mapped_rows_match_what_the_transformed_file_holds(
    app_db: Session, seeded: None, maker: sessionmaker[Session]
) -> None:
    """The swap is behaviour-preserving: the rows validation sees are the same
    rows, from a different place."""
    workspace, component, _ = _landed(app_db, maker, {"EffectiveStartDate": "2024-01-31"})
    result = transform.Result(headers=["EffectiveStartDate"], rows=[["2024-01-31"]], notes=[])
    customer_data.write_mapped(app_db, workspace.id, component, result)
    app_db.commit()

    headers, rows = customer_data.mapped_rows(app_db, workspace.id, component.id)
    assert "EffectiveStartDate" in headers
    at = headers.index("EffectiveStartDate")
    assert rows[0][at] == "2024-01-31"  # HDL text, as the .xlsx held it
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k mapped_rows -v --no-cov`
Expected: FAIL with `AttributeError: ... has no attribute 'mapped_rows'`

- [ ] **Step 3: Write the minimal implementation**

```python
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
    headers = [a.name for a in attributes]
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
            transform.format_value(getattr(row, slots[a.id]), a.data_type)[0]
            for a in attributes
        ]
        for row in found
    ]
    return headers, rows
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k mapped_rows -v --no-cov`
Expected: PASS

- [ ] **Step 5: Swap the row source in the run handler**

In `apps/api/charlie/routers/runs.py`, replace line 144:

```python
    headers, rows = customer_data.mapped_rows(db, workspace.id, component.id)
    if not rows:
        # Nothing landed yet, or a build before a0017 transformed this
        # component: the transformed file is still there to read.
        headers, rows = tx.rows_from_xlsx(_transformed(db, workspace, component))
```

Import `customer_data`.

- [ ] **Step 6: Run the existing run tests — the regression guard that matters most**

Run: `cd apps/api && uv run pytest tests/test_runs.py -v --no-cov`
Expected: PASS, untouched. These tests assert on findings and check results; if any fail, the swap changed behaviour and the conversion in `mapped_rows` or `write_mapped` is lossy. Fix the conversion, not the test.

- [ ] **Step 7: Write the failing test that a run reads the table, not the file**

Append to `apps/api/tests/test_customer_data.py`, reusing the `_landed` helper from Task 5:

```python
def test_a_run_reads_the_landed_rows_not_the_file(
    api: Api,
    login: None,
    app_db: Session,
    maker: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The .xlsx reader is made to fail: a run still works, because the rows
    come from customer_data_rows."""
    workspace, component, _ = _landed(app_db, maker, {"EffectiveStartDate": "2024-01-31"})
    result = transform.Result(headers=["EffectiveStartDate"], rows=[["2024-01-31"]], notes=[])
    customer_data.write_mapped(app_db, workspace.id, component, result)
    app_db.commit()

    def refuse(*_: Any, **__: Any) -> None:
        raise AssertionError("read the file, not the table")

    monkeypatch.setattr(tx, "rows_from_xlsx", refuse)
    body = api.post(
        f"/api/workspaces/{workspace.id}/components/{component.id}/runs/validate"
    )
    assert body["status"] in {"Passed", "Completed with findings"}
```

Add `from charlie.services import transform as tx` to the test imports, and check the validate route's real path and response keys against `tests/test_runs.py` before running — use whatever that suite already asserts.

- [ ] **Step 8: Run it, then the full suite**

Run: `cd apps/api && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green

- [ ] **Step 9: Commit**

```bash
git add apps/api/charlie/services/customer_data.py apps/api/charlie/routers/runs.py \
  apps/api/tests/test_runs.py apps/api/tests/test_customer_data.py
git commit -m "feat(runs): validation stages the landed rows, not the .xlsx

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 7: Step 1 shows what landed

**Files:**
- Modify: `apps/api/charlie/schemas/journey.py`
- Modify: `apps/api/charlie/routers/journey.py` (`_sheet_for` / `_workbook_out`, around lines 142-160)
- Modify: `apps/web/src/api/journey.ts` (types)
- Modify: `apps/web/src/pages/` the component step 1 panel (find it with `rg "Customer Data workbook" apps/web/src`)
- Test: `apps/api/tests/test_customer_data.py` (extend)

**Interfaces:**
- Consumes: `ComponentProgress.landed_rows`, `landed_at`, `land_notes`, `CustomerWorkbook.status`, `error`.
- Produces: the journey payload's component entry gains `landedRows: int`, `landedAt: str | None`, `landNotes: list[str]`, and the workbook entry gains `status: str`.

- [ ] **Step 1: Write the failing test**

```python
def test_the_journey_reports_what_landed(
    api: Api, login: None, app_db: Session, maker: sessionmaker[Session]
) -> None:
    workspace, bo = _worker_bo(app_db)
    api.post(
        f"/api/workspaces/{workspace.id}/business-objects/{bo.id}/workbook",
        files={
            "file": (
                "Worker.xlsx",
                _workbook({"PersonName": (["LastName"], [["Smith"], ["Jones"]])}),
                XLSX,
            )
        },
    )
    while customer_data.land_one(maker):
        pass
    body = api.get(f"/api/workspaces/{workspace.id}/journey")
    person = _find_component(body, "PersonName")
    assert person["landedRows"] == 2
    assert person["landedAt"] is not None
    assert body["workbooks"][0]["status"] == "Landed"
```

Match the real payload shape before writing this: read `schemas/journey.py` and the existing `test_journey.py` assertions, and use the actual key names and route. `_find_component` walks the payload to the named component.

- [ ] **Step 2: Run it to make sure it fails**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k reports_what_landed -v --no-cov`
Expected: FAIL with `KeyError: 'landedRows'`

- [ ] **Step 3: Add the fields to the schema and the handler**

Add `landed_rows: int = 0`, `landed_at: datetime | None = None`, `land_notes: list[str] = []` to the component schema and `status: str = ""` to the workbook schema, following the file's existing alias convention for camelCase. Fill them in the handler from `ComponentProgress` and `CustomerWorkbook`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd apps/api && uv run pytest tests/test_customer_data.py -k reports_what_landed -v --no-cov`
Expected: PASS

- [ ] **Step 5: Show it in the step 1 panel**

In the component step 1 panel, replace "No file uploaded yet" with the landing state when a workbook is present: `Landing…` while `status` is `Queued` or `Landing`, `{landedRows} records loaded` once `Landed`, and each `landNotes` entry as a warning line. Follow `docs/mockup/workspace-component.md` for the `.excel-strip` markup, and keep user-visible copy saying Mythics.

- [ ] **Step 6: Run the web checks and the full backend suite**

Run: `cd apps/web && npm run lint && npm run build`
Run: `cd apps/api && uv run pytest && uv run ruff check . && uv run mypy`
Expected: all green

- [ ] **Step 7: Commit**

```bash
git add apps/api/charlie/schemas/journey.py apps/api/charlie/routers/journey.py \
  apps/api/tests/test_customer_data.py apps/web/src
git commit -m "feat(journey): step 1 says how many records landed

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

## Notes for the implementer

- **Confirm two names before Task 4.** `files.load_bytes(key)` is written from how `routers/journey.py` reads a stored workbook today; check the real function in `services/files.py` and use that. Likewise the transform handler's local variable names in Task 5.
- **The 670-column table is a Core table on purpose.** Do not convert it to an ORM class to make a test easier to write; `select(customer_data_rows)` and `insert(customer_data_rows)` are the intended access.
- **`format_value` is the single conversion.** Landing, mapping and reading back all go through it, which is why the round-trip tests hold. Resist adding a second converter.
- **Watch the coverage gate.** `--cov-fail-under=80` applies to the full run. The new module is large; the tests above exercise landing, mapping and reading, which should clear it, but check the report rather than assuming.
