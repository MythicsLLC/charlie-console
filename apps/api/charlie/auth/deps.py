"""FastAPI dependencies for identity, CSRF and role checks.

Every router states who may call it with `require_roles(...)`. The UI hides
what these refuse; it never decides access on its own.
"""

import secrets
from collections.abc import Callable
from typing import Annotated

from fastapi import Cookie, Depends, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

from charlie.auth.sessions import COOKIE_NAME, load_session
from charlie.db import get_db
from charlie.models import AuthSession, Role, User

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

Db = Annotated[Session, Depends(get_db)]


def current_session(
    request: Request,
    db: Db,
    token: Annotated[str | None, Cookie(alias=COOKIE_NAME)] = None,
    csrf: Annotated[str | None, Header(alias="X-CSRF-Token")] = None,
) -> AuthSession:
    session = load_session(db, token)
    if session is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to continue")
    if request.method in UNSAFE_METHODS and not (
        csrf and secrets.compare_digest(csrf, session.csrf_token)
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missing or invalid CSRF token")
    return session


def current_user(session: Annotated[AuthSession, Depends(current_session)]) -> User:
    return session.user


CurrentUser = Annotated[User, Depends(current_user)]


def require_roles(*roles: Role) -> Callable[[User], User]:
    allowed = set(roles)

    def check(user: CurrentUser) -> User:
        if user.role not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your role cannot do this")
        return user

    return check
