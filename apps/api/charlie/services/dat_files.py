"""Stored business-object .dat files (Phase 4.2): the newest one, and whether
what it was built from has changed since. Shared by the .dat routes and the
push (4.3), which only sends a file that is still current. Also which records
the validation rejected, which are the ones the file is built without."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import ComponentProgress, DatFile, Run, RunKind


def aware(moment: datetime | None) -> datetime | None:
    """SQLite hands timestamps back without their zone; they were stored in UTC."""
    if moment is None or moment.tzinfo is not None:
        return moment
    return moment.replace(tzinfo=UTC)


def progress_of(db: Session, workspace_id: int, ids: list[int]) -> dict[int, ComponentProgress]:
    rows = db.scalars(
        select(ComponentProgress).where(
            ComponentProgress.workspace_id == workspace_id,
            ComponentProgress.component_id.in_(ids),
        )
    )
    return {p.component_id: p for p in rows}


def latest(db: Session, workspace_id: int, bo_id: int) -> DatFile | None:
    return db.scalar(
        select(DatFile)
        .where(DatFile.workspace_id == workspace_id, DatFile.business_object_id == bo_id)
        .order_by(DatFile.created_at.desc(), DatFile.id.desc())
        .limit(1)
    )


def excluded_lines(db: Session, workspace_id: int, component_id: int) -> set[int]:
    """Line numbers the latest validation keeps out of the .dat.

    An error rejects the records it flags and the rest of the component
    loads without them, so on a component that validated this is most of
    what the run has to say. The lines come from the run that decided it,
    not from the library as it stands now: a rule edited since then did not
    judge these rows.

    What counts is whether the run judged *these* rows, not whether it liked
    them. A line number means nothing against a different set of rows, so a
    run from before the rows were transformed again is ignored - the new rows
    have those line numbers too, and nothing has looked at them.

    Whether the run passed is a different question and not this one. A run
    that passed did so *because* these records are being left out, and one
    that failed - a finding that would load anyway, or a check that could
    not run - left the component unvalidated, where the caller never asks.
    """
    progress = db.get(ComponentProgress, (workspace_id, component_id))
    transformed = aware(progress.transformed_at if progress else None)
    if transformed is None:
        return set()
    run = db.scalar(
        select(Run)
        .where(
            Run.workspace_id == workspace_id,
            Run.component_id == component_id,
            Run.kind == RunKind.validate,
        )
        .order_by(Run.started_at.desc(), Run.id.desc())
        .limit(1)
    )
    finished = aware(run.finished_at) if run else None
    if run is None or finished is None or finished < transformed:
        return set()
    return {
        int(line)
        for result in run.results
        if not result.include_in_dat
        for line in result.excluded or []
    }


def stale_components(db: Session, row: DatFile) -> list[str]:
    """Components of the file that were transformed or validated again since it
    was built, or lost their validation."""
    built_at = aware(row.created_at) or datetime.now(UTC)
    progress = progress_of(db, row.workspace_id, [c["id"] for c in row.components])
    stale = []
    for component in row.components:
        p = progress.get(component["id"])
        validated = aware(p.validated_at if p else None)
        transformed = aware(p.transformed_at if p else None)
        if validated is None or validated > built_at or (transformed and transformed > built_at):
            stale.append(component["name"])
    return stale
