from fastapi import APIRouter, HTTPException, status
from sqlalchemy import text

from charlie.auth.deps import Db

router = APIRouter(prefix="/api/health", tags=["health"])


@router.get("")
def live() -> dict[str, str]:
    """The process is up."""
    return {"status": "ok"}


@router.get("/ready")
def ready(db: Db) -> dict[str, str]:
    """The process can serve traffic: the database answers."""
    try:
        db.execute(text("SELECT 1"))
    except Exception as err:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Database unavailable") from err
    return {"status": "ok"}
