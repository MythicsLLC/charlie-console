"""Sign-in, sign-out and the current account."""

import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.clerk import ClerkError, ClerkProfile, get_clerk
from charlie.auth.deps import CurrentPrincipal, Db, Directory, IdentityDb
from charlie.auth.directory import Account, UserDirectory
from charlie.auth.oidc import claims_of, get_oauth
from charlie.auth.sessions import end_session, start_session
from charlie.config import Settings, get_settings
from charlie.models import AuthSession, Role, User
from charlie.schemas.auth import AuthConfig, DevLogin, DevUser, Me, Preferences
from charlie.services.throttle import login_throttle

router = APIRouter(prefix="/api", tags=["auth"])

SettingsDep = Annotated[Settings, Depends(get_settings)]


def _me(account: Account, session: AuthSession) -> Me:
    return Me(
        id=account.id,
        username=account.username,
        display_name=account.display_name,
        role=account.role,
        theme=account.theme,
        csrf_token=session.csrf_token,
    )


@router.get("/auth/config")
def auth_config(identity_db: IdentityDb, settings: SettingsDep) -> AuthConfig:
    if settings.auth_mode == "oidc":
        return AuthConfig(mode="oidc")
    if settings.auth_mode == "clerk":
        return AuthConfig(mode="clerk", clerk_publishable_key=settings.clerk_publishable_key)
    users = identity_db.scalars(select(User).where(User.active).order_by(User.id))
    return AuthConfig(mode="dev", dev_users=[DevUser.model_validate(u) for u in users])


@router.post("/auth/dev-login", dependencies=[Depends(login_throttle)])
def dev_login(
    body: DevLogin,
    response: Response,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    settings: SettingsDep,
) -> Me:
    if settings.auth_mode != "dev":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    user = identity_db.scalar(select(User).where(User.username == body.username, User.active))
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown or inactive account")
    account = Account.of(user)
    directory.invalidate(user.id)  # the next request reads it fresh
    return _me(account, start_session(db, user.id, response, settings))


@router.get("/auth/login")
async def oidc_login(request: Request, settings: SettingsDep) -> Response:
    if settings.auth_mode != "oidc":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    client = get_oauth(settings).create_client("idp")
    response: Response = await client.authorize_redirect(request, settings.oidc_redirect_url)
    return response


@router.get("/auth/callback")
async def oidc_callback(
    request: Request,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    settings: SettingsDep,
) -> Response:
    if settings.auth_mode != "oidc":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    client = get_oauth(settings).create_client("idp")
    claims = claims_of(await client.authorize_access_token(request))
    # The database work is blocking: keep it off the event loop.
    return await run_in_threadpool(_finish_sso, claims, db, identity_db, directory, settings)


def _finish_sso(
    claims: dict[str, Any],
    db: Session,
    identity_db: Session,
    directory: UserDirectory,
    settings: Settings,
) -> Response:
    subject, email = claims.get("sub"), claims.get("email")
    user = identity_db.scalar(select(User).where(User.idp_subject == subject)) if subject else None
    if user is None and email and claims.get("email_verified", True):
        # First SSO sign-in: an administrator provisioned this person by email.
        unlinked = select(User).where(User.email == email.lower(), User.idp_subject.is_(None))
        user = identity_db.scalar(unlinked)
        if user is not None:
            user.idp_subject = subject
    if user is None or not user.active:
        return RedirectResponse(f"{settings.web_origin}/login?error=not_provisioned", 303)

    directory.invalidate(user.id)  # the next request reads it fresh
    response = RedirectResponse(f"{settings.web_origin}/", 303)
    start_session(db, user.id, response, settings)
    return response


PENDING = "Your account is waiting for an administrator to give you access to Mythics."


@router.post("/auth/clerk", dependencies=[Depends(login_throttle)])
def clerk_login(
    response: Response,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    settings: SettingsDep,
    authorization: Annotated[str | None, Header()] = None,
) -> Me:
    """Exchange a Clerk session token for a Charlie session.

    Every sign-in brings the person's Neon row up to date with Clerk: first
    sign-in links an account an administrator added by email, or creates a new
    one that stays inactive (no access) until an administrator activates it and
    sets its role.
    """
    if settings.auth_mode != "clerk":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in with Clerk first")
    clerk = get_clerk(settings)
    try:
        profile = clerk.profile(clerk.verify(token))
    except ClerkError as err:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(err)) from err

    user = sync_clerk_user(identity_db, profile)
    if not user.active:
        # Keep the new or updated row (the error would roll it back); the
        # person just can't come in yet.
        identity_db.commit()
        raise HTTPException(status.HTTP_403_FORBIDDEN, PENDING)
    account = Account.of(user)
    directory.invalidate(user.id)  # the next request reads it fresh
    return _me(account, start_session(db, user.id, response, settings))


def sync_clerk_user(identity_db: Session, profile: ClerkProfile) -> User:
    """Find, link or create the Neon user for a Clerk profile, and refresh it."""
    email = profile.email if profile.email_verified else None
    user = identity_db.scalar(select(User).where(User.idp_subject == profile.subject))
    if user is None and email:
        # An administrator added this person by email before their first sign-in.
        unlinked = select(User).where(User.email == email, User.idp_subject.is_(None))
        user = identity_db.scalar(unlinked)
        if user is not None:
            user.idp_subject = profile.subject
    if user is None:
        user = User(
            username=_free_username(identity_db, email or profile.subject),
            display_name=profile.display_name,
            idp_subject=profile.subject,
            role=Role.customer,  # least access; an administrator sets the real role
            active=False,
        )
        identity_db.add(user)
    user.display_name = profile.display_name
    if email and email != user.email:
        taken = identity_db.scalar(select(User).where(User.email == email, User.id != user.id))
        if taken is None:
            user.email = email
    identity_db.flush()
    return user


def _free_username(identity_db: Session, seed: str) -> str:
    base = re.sub(r"[^a-z0-9._-]+", "", seed.split("@")[0].lower())[:100] or "user"
    candidate, n = base, 1
    while identity_db.scalar(select(User.id).where(User.username == candidate)) is not None:
        n += 1
        candidate = f"{base}{n}"
    return candidate


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response, db: Db, principal: CurrentPrincipal) -> None:
    end_session(db, principal.session, response)


@router.get("/me")
def me(principal: CurrentPrincipal) -> Me:
    return _me(principal.account, principal.session)


@router.put("/me/preferences")
def set_preferences(
    body: Preferences,
    principal: CurrentPrincipal,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
) -> Preferences:
    user = identity_db.get(User, principal.account.id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to continue")
    user.theme = body.theme
    directory.changed(db, identity_db, user.id)
    return Preferences(theme=user.theme)
