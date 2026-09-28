"""Reads user records from the identity database (Neon), with a short cache.

Every authenticated request needs the caller's role and active flag. Asking
Neon each time would add a network round trip to every click and make the
whole app depend on Neon being up, so records are cached per process:

- a fresh entry (younger than USER_CACHE_SECONDS) is used as is;
- a stale entry triggers a re-read, but if Neon cannot be reached the stale
  entry keeps serving, so signed-in people keep working through an outage;
- with no entry at all and Neon down, the request fails with 503.

Local writes (preferences, deactivation) invalidate the entry immediately.
"""

import logging
import threading
import time
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from charlie.models import Role, Theme, User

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


class UserDirectory:
    def __init__(self, ttl_seconds: float) -> None:
        self.ttl = ttl_seconds
        self._entries: dict[int, tuple[Account | None, float]] = {}
        self._lock = threading.Lock()

    def get(self, identity_db: Session, user_id: int) -> Account | None:
        now = time.monotonic()
        with self._lock:
            cached = self._entries.get(user_id)
        if cached and now - cached[1] < self.ttl:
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
            self._entries[user_id] = (account, now)
        return account

    def put(self, account: Account) -> None:
        with self._lock:
            self._entries[account.id] = (account, time.monotonic())

    def invalidate(self, user_id: int) -> None:
        with self._lock:
            self._entries.pop(user_id, None)
