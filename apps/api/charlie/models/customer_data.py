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
    Index,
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
from charlie.models.core import Json
from charlie.services.banks import BANKS, VARCHAR_LIMIT

# `stage`: raw as landed from the tab, mapped once transform has rewritten the
# banks in place.
RAW = "raw"
MAPPED = "mapped"

BUILDERS: dict[str, Callable[[], TypeEngine[Any]]] = {
    f"varchar({VARCHAR_LIMIT})": lambda: String(VARCHAR_LIMIT),
    "varchar(1)": lambda: String(1),
    "text": Text,
    # Unconstrained in PostgreSQL, where Oracle NUMBER's full precision 38 and
    # scale to 127 are held exactly. SQLite has no decimal type and stores
    # these as floats, returning only 10 decimal places unless a scale is
    # given, so the test harness gets an explicit scale of 12 and is exact to
    # there. Production never rounds.
    "numeric": lambda: Numeric().with_variant(Numeric(38, 12), "sqlite"),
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
    Column("workspace_id", ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
    Column("component_id", ForeignKey("catalog_components.id", ondelete="CASCADE"), nullable=False),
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
    # {slot: the text that would not convert}. A typed bank cannot hold
    # "not a date", and an empty cell reads as clean, so without this the
    # unreadable value is gone before validation can report it.
    Column("unreadable", Json, nullable=False, default=dict, server_default="{}"),
    *bank_columns(),
    UniqueConstraint("workspace_id", "component_id", "record_no"),
    Index("ix_customer_data_rows_slice", "workspace_id", "component_id"),
)
