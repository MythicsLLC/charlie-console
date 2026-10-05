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
