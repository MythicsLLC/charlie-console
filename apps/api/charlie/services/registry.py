"""Which column of a workspace's staging table holds which attribute.

The template is the shape. A component's attributes are the METADATA line of
the golden template uploaded for it (`charlie.services.templates`), and those
are the columns a workspace stages - one row per attribute in
`workspace_attributes`, carrying the physical column it occupies.

The pod does not widen that. It used to: every attribute the mandatory-fields
report named for a component and the template did not carry was given one of
the fifteen reserved slots, on the reading that such a name could only be a
descriptive flexfield of that instance. It is not - Oracle reports an entity's
whole attribute list, so Worker arrived carrying GUID, PersonId, DateOfDeath
and PersonDuplicateCheck, none of them in anybody's template, none of them
ever filled, all of them labelled "flexfield" in the analyst's grid. A real
flexfield segment reaches the catalog the way every other attribute does: it
is in the METADATA line of the template that instance generates, so uploading
that template gives it a column named after itself rather than a slot.

The slots stay. Workspaces already hold rows in them, a row without a catalog
attribute still has to be placed somewhere, and `staging.reclaim_slots` gives
back the ones nothing is using.

A column name is assigned once and never renamed or reused. Adding an
attribute later takes a new column and leaves the rows already staged
reading correctly, which is the promise `ComponentAttribute.column_name`
already makes for bank slots. A change of type retires the row and allocates
a new column rather than retyping one in place.

This module is the only place a column name is assigned and stored.
`charlie.services.staging` builds every statement from the names it keeps, and
`rule_schema.staging_table` renders the DDL from the same rows, so what a rule
author reads and what the database holds cannot drift. The naming itself is
`rule_schema.column_for`, so the catalog's schema outside any workspace is
named the same way.
"""

from collections.abc import Collection, Sequence
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import (
    WorkspaceAttribute,
)
from charlie.models.base import utcnow
from charlie.services import banks, rule_schema

CATALOG, POD, WORKBOOK, TEMPLATE = "catalog", "pod", "workbook", "template"

# The staging table's own columns. An attribute called "Line Number" must not
# take `line_number`, so these are always spoken for. The names come from the
# rendered DDL, which is the same set the table is created with.
BOOKKEEPING = tuple(c.name for c in rule_schema.LOAD_COLUMNS)


class NoFlexSlot(Exception):
    """More flexfields than a component has slots for."""


def _slot(taken: Collection[str]) -> str:
    """The first flexfield slot this component has not spoken for."""
    free = next((name for name in rule_schema.FLEX_NAMES if name not in taken), "")
    if not free:
        raise NoFlexSlot(
            f"A component carries {rule_schema.FLEX} flexfields at most, and this one "
            "already has that many. Drop one before adding another."
        )
    return free


@dataclass(frozen=True)
class Wanted:
    """An attribute that needs a column, as the caller knows it."""

    name: str
    data_type: str
    attribute_id: int | None = None
    source: str = CATALOG


def table_for(component_name: str, taken: Collection[str]) -> str:
    """The staging table this component takes in its workspace's schema."""
    return rule_schema.column_for(rule_schema.staging_name(component_name), taken)


def all_rows(db: Session, workspace_id: int, component_id: int) -> list[WorkspaceAttribute]:
    """Every row for the slice, retired ones included: a retired row's column
    still exists in the table, so its name stays spoken for."""
    return list(
        db.scalars(
            select(WorkspaceAttribute)
            .where(
                WorkspaceAttribute.workspace_id == workspace_id,
                WorkspaceAttribute.component_id == component_id,
            )
            .order_by(WorkspaceAttribute.position, WorkspaceAttribute.id)
        ).all()
    )


def live(db: Session, workspace_id: int, component_id: int) -> list[WorkspaceAttribute]:
    """The rows that describe the table as it is written today."""
    return [row for row in all_rows(db, workspace_id, component_id) if row.retired_at is None]


def ensure(
    db: Session, workspace_id: int, component_id: int, wanted: Sequence[Wanted]
) -> list[WorkspaceAttribute]:
    """Give every wanted attribute a column, and return the live rows.

    Existing rows are left exactly as they are. A wanted attribute whose type
    has changed retires its row and takes a new column, because the rows
    already staged hold values of the old type in the old one.

    An attribute the catalog does not carry - a descriptive flexfield, from
    the pod or from the customer's own workbook - takes one of the reserved
    flexfield slots instead of a column named after it. Nothing can name
    those columns ahead of time, so the table reserves fifteen and the row
    records which of them this attribute went into. They are text, whatever
    the attribute's declared type: a slot cannot be a date in one workspace
    and a number in the next, and a flexfield is carried as it was written.
    """
    rows = all_rows(db, workspace_id, component_id)
    by_name = {row.name: row for row in rows if row.retired_at is None}
    taken = {row.column_name for row in rows} | set(BOOKKEEPING)
    position = max((row.position for row in rows), default=-1)
    added = False
    for item in wanted:
        flex = item.source != CATALOG
        # A slot is text whatever the pod calls the segment, so VARCHAR is what
        # the row holds - and so what a later run has to compare against. This
        # compared the segment's own type, which never equals the VARCHAR
        # stored for it: every run retired the row and took a fresh slot, so a
        # component with one NUMBER or DATE segment worked through all fifteen
        # in fifteen transforms and answered the sixteenth with a 500.
        data_type = "VARCHAR" if flex else banks.key_for(item.data_type)
        seen = by_name.get(item.name)
        if seen is not None:
            if seen.data_type == data_type:
                continue
            seen.retired_at = utcnow()
        position += 1
        column = _slot(taken) if flex else rule_schema.column_for(item.name, taken)
        taken.add(column)
        fresh = WorkspaceAttribute(
            workspace_id=workspace_id,
            component_id=component_id,
            attribute_id=item.attribute_id,
            name=item.name,
            column_name=column,
            data_type=data_type,
            source=item.source,
            position=position,
        )
        db.add(fresh)
        by_name[item.name] = fresh
        added = True
    if added:
        db.flush()  # the rows are read back by column name straight away
    return live(db, workspace_id, component_id)
