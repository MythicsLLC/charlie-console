"""Stored business-object .dat files (Phase 4.2): the newest one, and whether
what it was built from has changed since. Shared by the .dat routes and the
push (4.3), which only sends a file that is still current."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import ComponentProgress, DatFile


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
