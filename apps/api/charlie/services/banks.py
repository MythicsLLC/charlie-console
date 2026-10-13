"""The attribute banks of `customer_data_rows`, and which slot an attribute takes.

A component's attributes are generic columns in one shared table: one bank per
datatype Oracle Fusion Cloud uses, so a NUMBER attribute lands in a numeric
column and a DATE in a date column. An attribute keeps its slot for life
(`ComponentAttribute.column_name`), so adding an attribute later takes the next
free slot and rows written by an earlier build still read correctly.

The migration that creates the table carries its own copy of this layout, the
way a0014 does, so the migration stays fixed even when this moves.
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


def key_for(data_type: str) -> str:
    """The name of the bank this Fusion type belongs to. An empty or
    unrecognised type is varchar, as `bank_for` reads it, so a stored type is
    always one `rule_schema.TYPE_MAP` and `BUILDERS` can both look up."""
    key = (data_type or "").strip().upper()
    return key if key in BANKS else DEFAULT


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
