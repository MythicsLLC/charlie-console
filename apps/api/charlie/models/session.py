"""Sign-in sessions (server PostgreSQL): checked on every request, so kept local."""

from datetime import datetime

from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from charlie.models.base import AppBase, Timestamped


class AuthSession(Timestamped, AppBase):
    """A signed-in browser. The cookie holds a random token; only its hash is stored."""

    __tablename__ = "auth_sessions"

    id: Mapped[int] = mapped_column(primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    csrf_token: Mapped[str] = mapped_column(String(64))
    # users.id in the identity database. Different database, so no foreign
    # key: deactivating or deleting a user must end their sessions explicitly
    # (charlie.users does), and load_session re-checks the user regardless.
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class UserRevision(AppBase):
    """How many times a user's identity record has changed through the app.

    Each API worker caches identity records (charlie.auth.directory); a
    worker's cache is only as current as the revision it read. Kept here,
    beside the sessions every request already reads, so a change made on one
    worker reaches the others on their next request without asking Neon.
    """

    __tablename__ = "user_revisions"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    revision: Mapped[int] = mapped_column(Integer, default=0)


class LoginAttempt(AppBase):
    """Sign-in attempts per client address in the current window (throttle)."""

    __tablename__ = "login_attempts"

    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    count: Mapped[int] = mapped_column(Integer, default=0)
