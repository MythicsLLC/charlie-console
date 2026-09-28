"""Server-side sessions: an opaque cookie token mapped to a row in auth_sessions.

Only the SHA-256 of the token is stored, so a database read does not yield
usable cookies. Each session carries its own CSRF token (synchronizer pattern).
Sessions live in the server's own database; the user they belong to is
checked against the identity database on use (see deps.current_principal).
"""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import AuthSession

COOKIE_NAME = "charlie_session"


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _aware(moment: datetime) -> datetime:
    # SQLite hands back naive datetimes; PostgreSQL keeps the zone.
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def start_session(db: Session, user_id: int, response: Response, settings: Settings) -> AuthSession:
    token = secrets.token_urlsafe(32)
    session = AuthSession(
        token_hash=_hash(token),
        csrf_token=secrets.token_urlsafe(32),
        user_id=user_id,
        expires_at=datetime.now(UTC) + timedelta(hours=settings.session_ttl_hours),
    )
    db.add(session)
    db.flush()
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=settings.session_ttl_hours * 3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return session


def load_session(db: Session, token: str | None) -> AuthSession | None:
    if not token:
        return None
    session = db.scalar(select(AuthSession).where(AuthSession.token_hash == _hash(token)))
    if session is None:
        return None
    if _aware(session.expires_at) <= datetime.now(UTC):
        db.delete(session)
        return None
    return session


def end_session(db: Session, session: AuthSession, response: Response) -> None:
    db.execute(delete(AuthSession).where(AuthSession.id == session.id))
    response.delete_cookie(COOKIE_NAME, path="/")


def end_all_sessions(db: Session, user_id: int) -> int:
    """Signs a user out everywhere. Returns how many sessions were ended."""
    result = db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
    return int(getattr(result, "rowcount", 0) or 0)


def purge_expired(db: Session) -> int:
    """Deletes sessions past their expiry. Run periodically (charlie.maintenance)."""
    result = db.execute(delete(AuthSession).where(AuthSession.expires_at <= datetime.now(UTC)))
    return int(getattr(result, "rowcount", 0) or 0)
