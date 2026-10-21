"""The two events that take the customer's records out of the database, and
nothing else that does.

There are exactly two:

    a workbook is uploaded into a business object  (routers/journey)
    a load of a business object finishes in Oracle (services/push)

Both call `records` below, with the components of the one business object they
are about. One function, two callers, so the two events cannot drift apart and
a third cannot appear quietly: anything else that stops trusting the staged
rows calls `staging.unstamp` and leaves them where they are.

What goes is the customer's own data, wherever this server keeps a copy of it:

    customer_data_rows              the tabs as they landed
    ws_<id>.stg_<component>         the transformed rows a run read
    transformed_<component>.xlsx    the analyst's download
    run_results.sample / reasons    the records a validation flagged
                        / flagged / excluded

What stays is every decision anyone made about how this workspace loads,
because none of it is the customer's data and all of it is expensive to make
again:

    attribute_overrides     required, key and included, per workspace
    component_attributes    the catalog's shape, lookups, transformations
    workspace_attributes    the workspace's columns, flexfields among them
    ws_<id>.stg_<component> the table itself, and every column in it
    source_keys             the component's own key templates
    attributes_reviewed_*   somebody read the attributes and signed them off
    rules                   attached rules, and the runs as history

A flexfield deserves the plainest statement of it: the column it lives in is
never dropped, and `workspace_attributes` is never touched here. A wipe empties
the table; it does not reshape it. The next workbook lands into the shape this
workspace already agreed on.

The run rows themselves stay too. A run is history - who validated, when, what
passed - and history is not customer data. The records it quoted as evidence
are, so those are emptied out of it while the run goes on reading the way it
read on the day.
"""

import logging
from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from charlie.models import ComponentProgress, Run, RunResult
from charlie.services import customer_data, files, staging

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
