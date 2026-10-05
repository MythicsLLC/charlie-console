"""Rate limiting for sign-in (plan §6): at most LOGIN_ATTEMPTS_PER_WINDOW
attempts per client address per LOGIN_WINDOW_SECONDS, successful or not.

The counts live in the local database so every API worker shares them. A
window starts with the first attempt; once it is over the count starts again.
Behind the proxy, uvicorn's --proxy-headers makes request.client the real
client address.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from charlie.config import Settings, get_settings
from charlie.db import get_db
from charlie.models import LoginAttempt


def now() -> datetime:
    return datetime.now(UTC)


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def count(db: Session, key: str, window: timedelta) -> tuple[int, datetime]:
    """Records one attempt; the attempts in the current window, and when it ends."""
    moment = now()
    row = db.get(LoginAttempt, key, with_for_update=True)
    if row is None:
        try:
            with db.begin_nested():
                db.add(LoginAttempt(key=key, window_start=moment, count=1))
            return 1, moment + window
        except IntegrityError:
            row = db.get(LoginAttempt, key, with_for_update=True)
            assert row is not None  # noqa: S101 (another request just inserted it)
    started = _aware(row.window_start)
    if moment - started >= window:
        row.window_start, row.count = moment, 1
        db.flush()
        return 1, moment + window
    db.execute(
        update(LoginAttempt).where(LoginAttempt.key == key).values(count=LoginAttempt.count + 1)
    )
    db.refresh(row)
    return row.count, started + window


def login_throttle(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """A dependency for sign-in routes: 429 with Retry-After once over the limit."""
    address = request.client.host if request.client else "unknown"
    window = timedelta(seconds=settings.login_window_seconds)
    attempts, ends = count(db, f"login:{address}", window)
    # Committed now, so a refused request still counts.
    db.commit()
    if attempts > settings.login_attempts_per_window:
        wait = max(1, int((ends - now()).total_seconds()))
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many sign-in attempts. Try again in a few minutes.",
            headers={"Retry-After": str(wait)},
        )
