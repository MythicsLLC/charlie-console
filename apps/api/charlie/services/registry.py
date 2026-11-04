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

A column is named after the attribute, as HDL spells it: `PersonNumber`, not
`person_number`. The naming itself is `rule_schema.identifier`, so the
catalog's schema outside any workspace is named the same way, and
`rule_schema.sql_name` is what puts the quotes a mixed-case name needs around
it wherever one is written into SQL.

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
author reads and what the database holds cannot drift.
"""

from collections.abc import Collection, Sequence
from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from charlie.models import (
    AttributeOverride,
    ComponentAttribute,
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
    """An attribute that needs a column, as the caller knows it.

    The three load settings are what a *new* row starts at. A row that is
    already here keeps its own: they are the analyst's from the moment the
    component joined the workspace, and a sync is not a reason to undo them.
    """

    name: str
    data_type: str
    attribute_id: int | None = None
    source: str = CATALOG
    required: bool = False
    key: bool = False
    included: bool = True


@dataclass(frozen=True)
class Drift:
    """What the library's template says that this workspace does not."""

    added: list[str]
    removed: list[str]
    retyped: list[str]

    @property
    def any(self) -> bool:
        return bool(self.added or self.removed or self.retyped)


def table_for(component_name: str, taken: Collection[str]) -> str:
    """The staging table this component takes in its workspace's schema: the
    component's own name, and a free variant where two of them agree but for
    case (`charlie.services.rule_schema.identifier`)."""
    return rule_schema.identifier(component_name, taken)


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
        column = _slot(taken) if flex else rule_schema.identifier(item.name, taken)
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
            # The row this one supersedes kept the analyst's settings; a type
            # that changed is not a reason to hand them back their defaults.
            required=seen.required if seen is not None else item.required,
            key=seen.key if seen is not None else item.key,
            included=seen.included if seen is not None else item.included,
        )
        db.add(fresh)
        by_name[item.name] = fresh
        added = True
    if added:
        db.flush()  # the rows are read back by column name straight away
    return live(db, workspace_id, component_id)


def catalog_wanted(db: Session, component_id: int, workspace_id: int | None = None) -> list[Wanted]:
    """The library's attributes for a component, in template order: what a
    workspace joining it starts from.

    With a workspace, its `attribute_overrides` are folded in. Those were how
    a workspace said "not this one" before a0034 gave it a copy of its own,
    and a workspace that has never been transformed has no copy to migrate -
    so they are read here, once, as it takes one.
    """
    overrides = (
        {
            o.attribute_id: o
            for o in db.scalars(
                select(AttributeOverride).where(AttributeOverride.workspace_id == workspace_id)
            )
        }
        if workspace_id is not None
        else {}
    )

    def said(attribute_id: int, field: str, base: bool) -> bool:
        own = getattr(overrides.get(attribute_id), field, None)
        return base if own is None else bool(own)

    return [
        Wanted(
            a.name,
            a.data_type,
            a.id,
            CATALOG,
            said(a.id, "required", a.required),
            said(a.id, "key", a.key),
            said(a.id, "included", a.included),
        )
        for a in db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id == component_id)
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        )
    ]


def copied_from(db: Session, workspace_id: int, component_id: int) -> list[Wanted]:
    """Another workspace's attributes for the component, as it loads them.

    What a clone takes. A clone is another one of the workspace it was made
    from, so it starts where that one stands - an attribute somebody turned
    off is off in the clone - and not where the library happens to stand now.
    A removed row is not copied: it is there to explain a column the clone has
    nothing in.
    """
    return [
        Wanted(
            row.name,
            row.data_type,
            row.attribute_id,
            row.source,
            row.required,
            row.key,
            row.included,
        )
        for row in live(db, workspace_id, component_id)
        if row.removed_at is None
    ]


def adopt(
    db: Session, workspace_id: int, component_id: int, *, clone_of: int | None = None
) -> list[WorkspaceAttribute]:
    """Give this workspace its own copy of the component's attributes.

    Called when the component joins a workspace, and again on first read for
    a workspace that predates a0034. Idempotent: a workspace that already has
    the template's rows for the component has already answered this, and the
    library is not allowed to answer it a second time - that is what `sync`
    is for.

    What counts as having answered is a row the template put there, not any
    row at all. A flexfield is a column the template never carried, and
    mapping one is allowed before the component has ever been transformed -
    so "any row" let a single mapped flexfield stand for the whole template.
    The copy was never taken, and the component staged that one column and
    nothing else: a .dat of one flexfield where the customer's data should
    have been. A row this workspace stopped loading still counts, removed or
    retired: that is an answer, and the library does not get to overrule it.
    """
    if any(row.source == CATALOG for row in all_rows(db, workspace_id, component_id)):
        return live(db, workspace_id, component_id)
    wanted = (
        copied_from(db, clone_of, component_id)
        if clone_of is not None
        else catalog_wanted(db, component_id, workspace_id)
    )
    return ensure(db, workspace_id, component_id, wanted)


def release(db: Session, workspace_id: int, component_id: int) -> int:
    """Let go of this workspace's copy of a component's attributes.

    The component has left the workspace, so the copy describes nothing: a
    column registry for a table that is being dropped with it
    (`charlie.services.wipe.component_left`). Deleted rather than marked,
    because `adopt` is what a component joining a workspace goes through and
    it answers "has this workspace already decided?" by whether there are
    rows - so a copy left behind would be handed back, stale, to a component
    that joins again months later instead of the library's template as it
    stands then.

    Returns how many rows went. Retired and removed rows go too: they are
    there to explain columns of a table that is no longer there.
    """
    rows = all_rows(db, workspace_id, component_id)
    # Through the session rather than one DELETE statement: a component's
    # attributes are tens of rows, and this way the objects the session is
    # already holding go with them, so the next `adopt` cannot be handed one
    # back out of the identity map.
    for row in rows:
        db.delete(row)
    db.flush()
    return len(rows)


@dataclass(frozen=True)
class FlexMap:
    """One column the customer's sheet has and the template has not, and what
    this workspace does with it: a slot to carry it in, and what its values
    mean. An empty slot means "do not load this one"."""

    column: str
    slot: str = ""
    declared_type: str = ""


class SlotTaken(Exception):
    """Two columns were pointed at one slot. A slot carries one column."""


def flex_row(rows: Sequence[WorkspaceAttribute], column: str) -> WorkspaceAttribute | None:
    """The row carrying this column of the customer's sheet, if one does.

    Matched the way the transform matches a header - loosely - because that
    is how the column reached the row in the first place.
    """
    wanted = rule_schema.snake(column)
    for row in rows:
        if row.source != WORKBOOK or row.retired_at is not None:
            continue
        if rule_schema.snake(row.source_column or row.name) == wanted:
            return row
    return None


def map_workbook_columns(
    db: Session, workspace_id: int, component_id: int, mapping: Sequence[FlexMap]
) -> list[WorkspaceAttribute]:
    """Carry these columns of the customer's sheet in flexfield slots.

    A flexfield is a column the customer's workbook has that the golden
    template does not: the instance has segments the template never carried,
    and the customer fills them in columns of their own naming. There is
    nowhere in the HDL shape for such a column, which is what the fifteen
    reserved slots are for - this is what puts one in a slot.

    Mapping is per workspace and undone by unmapping: a column pointed at no
    slot stops being loaded and its row goes, so the slot is free for the
    next one. The slot keeps whatever was staged in it until the next
    transform rewrites the table, which is the same promise every other
    column here makes.
    """
    rows = all_rows(db, workspace_id, component_id)
    live_rows = [row for row in rows if row.retired_at is None]
    # What each slot is carrying now, so a slot is never handed to two
    # columns and a column never quietly takes somebody else's.
    held = {
        row.column_name: row
        for row in live_rows
        if row.column_name in rule_schema.FLEX_NAMES and row.removed_at is None
    }
    position = max((row.position for row in rows), default=-1)

    asked: dict[str, str] = {}
    for item in mapping:
        if not item.slot:
            continue
        if item.slot not in rule_schema.FLEX_NAMES:
            raise SlotTaken(f"{item.slot} is not one of this component's flexfield slots.")
        clash = asked.get(item.slot)
        if clash:
            raise SlotTaken(f"{clash} and {item.column} were both pointed at {item.slot}.")
        asked[item.slot] = item.column

    for item in mapping:
        row = flex_row(live_rows, item.column)
        if not item.slot:
            # No longer loaded. The row goes; the column in the table stays
            # until a transform rewrites it, and `staging.reclaim_slots`
            # hands the slot back once it holds nothing.
            if row is not None:
                db.delete(row)
            continue
        taken = held.get(item.slot)
        if taken is not None and taken is not row:
            raise SlotTaken(f"{item.slot} already carries {taken.name}. A slot carries one column.")
        if row is None:
            position += 1
            row = WorkspaceAttribute(
                workspace_id=workspace_id,
                component_id=component_id,
                attribute_id=None,
                name=item.column,
                column_name=item.slot,
                # The slot's own type, which is text for every workspace;
                # what the values mean travels as `declared_type`.
                data_type="VARCHAR",
                source=WORKBOOK,
                position=position,
            )
            db.add(row)
        elif row.column_name != item.slot:
            # Moved to another slot: the column it was in keeps whatever was
            # staged there, and the next transform writes the new one.
            row.column_name = item.slot
        held.pop(row.column_name, None)
        held[item.slot] = row
        row.name = item.column
        row.source_column = item.column
        row.declared_type = item.declared_type
        row.included = True
    db.flush()
    return live(db, workspace_id, component_id)


def unlink(db: Session, attribute_ids: Collection[int]) -> None:
    """Let go of catalog attributes that are about to be deleted.

    A workspace's row outlives the library's: the column is still in its
    staging table with the customer's values in it, and a sync is what tells
    the workspace the library has dropped the attribute. The foreign key says
    SET NULL for the same reason (a0034); this says it in the one place that
    deletes a catalog attribute, so it holds whatever the database was asked
    to do about it.
    """
    if not attribute_ids:
        return
    db.execute(
        update(WorkspaceAttribute)
        .where(WorkspaceAttribute.attribute_id.in_(list(attribute_ids)))
        .values(attribute_id=None)
    )


def _drift(
    rows: list[WorkspaceAttribute], wanted: list[Wanted]
) -> tuple[Drift, dict[str, Wanted], list[WorkspaceAttribute]]:
    """What the library has that this workspace has not, and the other way
    about. Shared by the question and the act, so the dialog that asks cannot
    describe one thing and the button do another."""
    here = {row.name: row for row in rows if row.removed_at is None}
    there = {item.name: item for item in wanted}
    added = [name for name in there if name not in here]
    removed = [name for name in here if name not in there and here[name].source == CATALOG]
    retyped = [
        name
        for name, item in there.items()
        if name in here and here[name].data_type != banks.key_for(item.data_type)
    ]
    gone = [row for name, row in here.items() if name in removed]
    return Drift(added=added, removed=removed, retyped=retyped), there, gone


def drift(db: Session, workspace_id: int, component_id: int) -> Drift:
    """What a sync would change, without changing it."""
    found, _, _ = _drift(all_rows(db, workspace_id, component_id), catalog_wanted(db, component_id))
    return found


def sync(db: Session, workspace_id: int, component_id: int) -> Drift:
    """Bring this workspace's copy up to the library's template.

    What the template adds is added, with the library's defaults. What it no
    longer lists stops being loaded and keeps its column, because the staged
    rows still hold values in it and dropping a column is the one thing this
    module never does. An attribute both of them have keeps every decision
    this workspace made about it - that is the whole reason the copy exists.
    """
    rows = all_rows(db, workspace_id, component_id)
    wanted = catalog_wanted(db, component_id)
    found, there, gone = _drift(rows, wanted)
    for row in gone:
        row.removed_at = utcnow()
        row.included = False
    # An attribute the library dropped and has brought back: the column it
    # had is still here, with whatever was staged in it, so it is that row
    # that comes back rather than a second column holding the same name.
    for row in rows:
        if row.removed_at is not None and row.name in there and row.retired_at is None:
            row.removed_at = None
            row.attribute_id = there[row.name].attribute_id
            row.included = there[row.name].included
    # Re-tie the rows whose catalog attribute was deleted and written again:
    # the id moved, the attribute did not.
    by_name = {row.name: row for row in rows if row.retired_at is None}
    for name, item in there.items():
        held = by_name.get(name)
        if held is not None and held.attribute_id != item.attribute_id:
            held.attribute_id = item.attribute_id
    ensure(db, workspace_id, component_id, [there[name] for name in found.added])
    if found.retyped:
        ensure(db, workspace_id, component_id, [there[name] for name in found.retyped])
    db.flush()
    return found
