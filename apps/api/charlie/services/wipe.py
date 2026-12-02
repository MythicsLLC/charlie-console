"""The events that take the customer's records out of the database, and
nothing else that does.

Two of them empty a component this workspace still loads:

    a workbook is uploaded into a business object  (routers/journey)
    a load of a business object finishes in Oracle (services/push)

Both call `records` below, with the components of the one business object they
are about. One function, two callers, so the two cannot drift apart and a
third cannot appear quietly: anything else that stops trusting the staged
rows calls `staging.unstamp` and leaves them where they are.

The third is not about the records at all - the component stops being part of
the workspace:

    a component is removed from a workspace  (routers/workspaces)

That calls `component_left`, which lets go of everything the workspace held
for it: the rows, the table holding them, the copy of the attributes naming
its columns, and where it stood in the journey. It is the one event that
drops a column of a workspace's own, and it can only mean what it says -
there is no component left here to load into that shape.

What goes is the customer's own data, wherever this server keeps a copy of it:

    customer_data_rows              the tabs as they landed
    ws_<id>."<Component>"           the transformed rows a run read
    transformed_<component>.xlsx    the analyst's download
    run_results.sample / reasons    the records a validation flagged
                        / flagged / excluded

What stays, for the two that empty a component the workspace still loads, is
every decision anyone made about how it loads, because none of it is the
customer's data and all of it is expensive to make again:

    attribute_overrides     required, key and included, per workspace
    component_attributes    the catalog's shape, lookups, transformations
    workspace_attributes    the workspace's columns, flexfields among them
    ws_<id>."<Component>"   the table itself, and every column in it
    source_keys             the component's own key templates
    iterators               what each of its counts is moved on by, and
                            what starts it again
    attributes_reviewed_*   somebody read the attributes and signed them off
    rules                   attached rules, and the runs as history

A flexfield deserves the plainest statement of it: the column it lives in is
never dropped by a wipe, and `workspace_attributes` is never touched by one. A
wipe empties the table; it does not reshape it. The next workbook lands into
the shape this workspace already agreed on. A component that has left the
workspace is the one exception, and it is not an exception to the reasoning:
there is no shape to keep agreeing on.

The run rows themselves stay too. A run is history - who validated, when, what
passed - and history is not customer data. The records it quoted as evidence
are, so those are emptied out of it while the run goes on reading the way it
read on the day.
"""

import logging
from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from charlie.models import ComponentProgress, Run, RunResult, WorkspaceComponent
from charlie.services import customer_data, files, registry, staging

log = logging.getLogger("charlie.wipe")


@dataclass(frozen=True)
class Wiped:
    """What one wipe took, for the audit trail and the load's archive."""

    components: int
    landed_rows: int
    staged_rows: int
    runs: int

    @property
    def rows(self) -> int:
        return self.landed_rows + self.staged_rows

    def as_json(self) -> dict[str, int]:
        return {
            "components": self.components,
            "landedRows": self.landed_rows,
            "stagedRows": self.staged_rows,
            "runs": self.runs,
        }


def records(db: Session, workspace_id: int, component_ids: list[int]) -> Wiped:
    """Take these components' customer records out of the database.

    The caller has already decided which components: the ones of the business
    object a workbook was uploaded into, or the ones that went into the file a
    pod has just loaded. Anything else is somewhere in its own journey and is
    not touched.
    """
    if not component_ids:
        return Wiped(0, 0, 0, 0)
    staged = 0
    for component_id in component_ids:
        progress = db.get(ComponentProgress, (workspace_id, component_id))
        if progress is not None:
            forget_transform(db, progress)
        staged += staging.clear(db, workspace_id, component_id)
    landed = customer_data.clear_landing(db, workspace_id, component_ids)
    runs = forget_evidence(db, workspace_id, component_ids)
    wiped = Wiped(components=len(component_ids), landed_rows=landed, staged_rows=staged, runs=runs)
    log.info("wiped workspace %s: %s", workspace_id, wiped.as_json())
    return wiped


@dataclass(frozen=True)
class Left:
    """What a workspace let go of when a component left it."""

    attributes: int = 0  # rows of its copy of the component's attributes
    staged_rows: int = 0
    runs: int = 0  # runs whose quoted records were emptied
    table: bool = False  # it had a staging table, and the table was dropped

    def as_json(self) -> dict[str, object]:
        return {
            "attributes": self.attributes,
            "stagedRows": self.staged_rows,
            "runs": self.runs,
            "table": self.table,
        }


def component_left(db: Session, workspace_id: int, component_id: int) -> Left:
    """Everything this workspace held for a component that has left it.

    Removing a component is not a wipe. A wipe empties a component the
    workspace goes on loading, so it keeps the shape and every decision about
    it; this is the component going, so what describes how this workspace
    loaded it describes nothing:

        ws_<id>."<Component>"   dropped, with the rows transformed into it
        workspace_attributes    deleted - the columns that table had
        component_progress      deleted - where it stood in the journey
        run_results             the records a validation quoted, emptied

    That is also what makes a component joining again a fresh start: `adopt`
    reads "has this workspace decided?" off the rows being there, so letting
    them go is what makes the library's template - as it stands on the day it
    joins again - the thing it takes.

    The customer's workbook is not touched. It is their own file, uploaded
    into a business object rather than into this component, and a component
    that joins again lands it afresh. Its runs stay too: a run is history,
    and history is not the customer's data - only the records it quoted as
    evidence are, and those go with the rest.

    Called while the component is still linked to the workspace, because the
    link is what names the table.
    """
    link = db.get(WorkspaceComponent, (workspace_id, component_id))
    had_table = bool(link and link.table_name)
    staged = staging.drop_table(db, workspace_id, component_id)
    runs = forget_evidence(db, workspace_id, [component_id])
    progress = db.get(ComponentProgress, (workspace_id, component_id))
    if progress is not None:
        # The transformed workbook an analyst could download is a file in the
        # store, and the row pointing at it is about to go.
        forget_transform(db, progress)
        db.delete(progress)
    attributes = registry.release(db, workspace_id, component_id)
    db.flush()
    left = Left(attributes=attributes, staged_rows=staged, runs=runs, table=had_table)
    log.info("component %s left workspace %s: %s", component_id, workspace_id, left.as_json())
    return left


def forget_transform(db: Session, progress: ComponentProgress) -> None:
    """Drop the transformed file and every stamp that stood on it.

    Shared with the one other thing that invalidates a transform without
    destroying anything - a change to the source keys, which the rows were
    built from (`routers/journey`). That caller follows it with
    `staging.unstamp` and this one with `staging.clear`, which is the whole
    difference between the two.
    """
    files.delete(progress.transformed_key)
    progress.transformed_key, progress.transformed_rows, progress.transformed_by = "", 0, ""
    progress.transformed_at, progress.transform_notes = None, []
    # Later steps were confirmed against data that no longer stands.
    progress.validated_at = None
    progress.dat_reviewed_at, progress.dat_reviewed_by = None, ""


def forget_evidence(db: Session, workspace_id: int, component_ids: list[int]) -> int:
    """Empty the customer's records out of this component's run history.

    A failed check keeps up to `SANDBOX_ROW_CAP` of the rows it flagged, the
    reasons rendered against their values, and every line number it caught:
    the customer's data, in the database, under a different name. The run
    keeps its name, its verdict and its counts, so the history and the audit
    trail still read; what it quoted goes.

    Returns how many runs were emptied. Nothing is deleted, so a run of a
    component in another business object is untouched even when the same
    rule produced it.
    """
    runs = list(
        db.scalars(
            select(Run.id).where(
                Run.workspace_id == workspace_id, Run.component_id.in_(component_ids)
            )
        ).all()
    )
    if not runs:
        return 0
    db.execute(
        update(RunResult)
        .where(RunResult.run_id.in_(runs))
        .values(sample=[], reasons=[], flagged=[], excluded=[])
    )
    return len(runs)
