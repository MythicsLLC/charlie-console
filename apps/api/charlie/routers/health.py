"""Health endpoints.

`/ready` checks only the server's own database. The container healthcheck
polls it every few seconds, and a Neon hiccup must not get the API restarted:
signed-in users keep working from the user cache. Neon has its own endpoint
for monitoring. Poll that one rarely, because each call wakes a suspended
Neon compute (and bills for it).
"""

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import text

from charlie.auth.deps import Db, IdentityDb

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
