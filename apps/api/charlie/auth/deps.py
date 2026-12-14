"""FastAPI dependencies for identity, CSRF and role checks.

Every router states who may call it with `require_roles(...)`. The UI hides
what these refuse; it never decides access on its own.
"""

import secrets
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Cookie, Depends, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

from charlie.auth.directory import Account, UserDirectory, revision_of
from charlie.auth.sessions import COOKIE_NAME, load_session
from charlie.config import Settings, get_settings
from charlie.db import get_db, get_identity_db
from charlie.models import AuthSession, Role

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

# scope="function": commit (and close) before the response is sent. With the
# default scope the commit runs after the client already has its answer, and a
# follow-up request can read the data from before the change.
Db = Annotated[Session, Depends(get_db, scope="function")]
IdentityDb = Annotated[Session, Depends(get_identity_db, scope="function")]
SettingsDep = Annotated[Settings, Depends(get_settings)]


def get_directory(request: Request) -> UserDirectory:
    directory: UserDirectory = request.app.state.directory
    return directory


Directory = Annotated[UserDirectory, Depends(get_directory)]


@dataclass(frozen=True)
class Principal:
    session: AuthSession
    account: Account


def current_principal(
    request: Request,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    token: Annotated[str | None, Cookie(alias=COOKIE_NAME)] = None,
    csrf: Annotated[str | None, Header(alias="X-CSRF-Token")] = None,
) -> Principal:
    session = load_session(db, token)
    if session is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to continue")
    account = directory.get(identity_db, session.user_id, revision_of(db, session.user_id))
    if account is None or not account.active:
        db.delete(session)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to continue")
    if request.method in UNSAFE_METHODS and not (
        csrf and secrets.compare_digest(csrf, session.csrf_token)
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missing or invalid CSRF token")
    return Principal(session, account)


CurrentPrincipal = Annotated[Principal, Depends(current_principal)]


def current_user(principal: CurrentPrincipal) -> Account:
    return principal.account


CurrentUser = Annotated[Account, Depends(current_user)]


def require_roles(*roles: Role) -> Callable[[Account], Account]:
    allowed = set(roles)

    def check(user: CurrentUser) -> Account:
        if user.role not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Your role cannot do this")
        return user

    return check


# The two audiences most routes serve.
AdminUser = Annotated[Account, Depends(require_roles(Role.admin))]
StaffUser = Annotated[Account, Depends(require_roles(Role.admin, Role.analyst))]
