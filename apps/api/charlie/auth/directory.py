"""Reads user records from the identity database (Neon), with a short cache.

Every authenticated request needs the caller's role and active flag. Asking
Neon each time would add a network round trip to every click and make the
whole app depend on Neon being up, so records are cached per process:

- a fresh entry (younger than USER_CACHE_SECONDS) is used as is;
- a stale entry triggers a re-read, but if Neon cannot be reached the stale
  entry keeps serving, so signed-in people keep working through an outage;
- with no entry at all and Neon down, the request fails with 503.

The API runs several worker processes, each with its own cache. A change made
through the app (a preference, a role) goes through `changed`, which commits
it to Neon and then bumps the user's revision in the local database. Every
request reads that revision next to its session, and a cached entry from an
older revision is re-read, so the change reaches every worker on its next
request. Neon commits first: a worker that sees the new revision can only
read the new record.
"""

import logging
import threading
import time
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from charlie.models import Role, Theme, User, UserRevision

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Account:
    """A detached, immutable snapshot of a user, safe to cache and share."""

    id: int
    username: str
    display_name: str
    role: Role
    active: bool
    theme: Theme | None

    @classmethod
    def of(cls, user: User) -> "Account":
        return cls(user.id, user.username, user.display_name, user.role, user.active, user.theme)


def revision_of(app_db: Session, user_id: int) -> int:
    """The user's current revision; 0 until the app first changes them."""
    return app_db.scalar(select(UserRevision.revision).where(UserRevision.user_id == user_id)) or 0


class UserDirectory:
    def __init__(self, ttl_seconds: float) -> None:
        self.ttl = ttl_seconds
        # user id -> (account, revision it was read at, when it was read)
        self._entries: dict[int, tuple[Account | None, int, float]] = {}
        self._lock = threading.Lock()

    def get(self, identity_db: Session, user_id: int, revision: int = 0) -> Account | None:
        now = time.monotonic()
        with self._lock:
            cached = self._entries.get(user_id)
        if cached and cached[1] == revision and now - cached[2] < self.ttl:
            return cached[0]
        try:
            user = identity_db.get(User, user_id)
        except OperationalError as err:
            identity_db.rollback()
            if cached:
                log.warning("Identity database unreachable; serving cached user %s", user_id)
                return cached[0]
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "The user directory is unreachable. Try again shortly.",
            ) from err
        account = Account.of(user) if user else None
        with self._lock:
            self._entries[user_id] = (account, revision, now)
        return account

    def invalidate(self, user_id: int) -> None:
        with self._lock:
            self._entries.pop(user_id, None)

    def changed(self, app_db: Session, identity_db: Session, user_id: int) -> None:
        """Publishes a change to a user's identity record to every worker.

        Commits the identity transaction first, then bumps the revision (which
        commits with the request's local transaction).
        """
        identity_db.commit()
        bump_revision(app_db, user_id)
        self.invalidate(user_id)


def bump_revision(app_db: Session, user_id: int) -> None:
    """Moves the user to a new revision. The first change inserts the row; if
    another request inserted it at the same moment, this one increments it."""
    for _ in range(2):
        bumped = app_db.execute(
            update(UserRevision)
            .where(UserRevision.user_id == user_id)
            .values(revision=UserRevision.revision + 1)
        )
        if getattr(bumped, "rowcount", 0):
            return
        try:
            with app_db.begin_nested():
                app_db.add(UserRevision(user_id=user_id, revision=1))
            return
        except IntegrityError:
            continue
    raise RuntimeError(f"could not record a change to user {user_id}")
