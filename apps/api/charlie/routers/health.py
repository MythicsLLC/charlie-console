"""Health endpoints.

`/ready` checks only the server's own database. The container healthcheck
polls it every few seconds, and a Neon hiccup must not get the API restarted:
signed-in users keep working from the user cache. Neon has its own endpoint
for monitoring. Poll that one rarely, because each call wakes a suspended
Neon compute (and bills for it). `/worker` says whether the push worker is
keeping up; it is for monitoring too (infra/prod/monitor.sh).
"""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, select, text

from charlie.auth.deps import Db, IdentityDb
from charlie.models import Upload, UploadStatus

router = APIRouter(prefix="/api/health", tags=["health"])


@router.get("")
def live() -> dict[str, str]:
    """The process is up."""
    return {"status": "ok"}


@router.get("/ready")
def ready(db: Db) -> dict[str, str]:
    """The process can serve traffic: the server's database answers."""
    try:
        db.execute(text("SELECT 1"))
    except Exception as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Database unavailable") from err
    return {"status": "ok"}


@router.get("/identity")
def identity(identity_db: IdentityDb) -> dict[str, str]:
    """The identity database (Neon) answers. For monitoring, not for probes."""
    try:
        identity_db.execute(text("SELECT 1"))
    except Exception as err:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Identity database unavailable"
        ) from err
    return {"status": "ok"}


STALL = timedelta(minutes=5)


@router.get("/worker")
def worker(db: Db) -> dict[str, str | int]:
    """The push worker keeps up: no queued or running push has been due for
    more than five minutes. For monitoring; counts only, nothing about content."""
    overdue = (
        db.scalar(
            select(func.count())
            .select_from(Upload)
            .where(
                Upload.status.in_([UploadStatus.queued, UploadStatus.in_progress]),
                Upload.next_poll_at < datetime.now(UTC) - STALL,
            )
        )
        or 0
    )
    if overdue:
        noun = "push has" if overdue == 1 else "pushes have"
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            f"{overdue} {noun} waited over 5 minutes for the worker",
        )
    return {"status": "ok", "overdue": 0}
