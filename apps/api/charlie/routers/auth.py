"""Sign-in, sign-out and the current account."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import CurrentPrincipal, Db, Directory, IdentityDb
from charlie.auth.directory import Account, UserDirectory
from charlie.auth.oidc import claims_of, get_oauth
from charlie.auth.sessions import end_session, start_session
from charlie.config import Settings, get_settings
from charlie.models import AuthSession, User
from charlie.schemas.auth import AuthConfig, DevLogin, DevUser, Me, Preferences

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
    users = identity_db.scalars(select(User).where(User.active).order_by(User.id))
    return AuthConfig(mode="dev", dev_users=[DevUser.model_validate(u) for u in users])


@router.post("/auth/dev-login")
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
    directory.put(account)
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

    directory.put(Account.of(user))
    response = RedirectResponse(f"{settings.web_origin}/", 303)
    start_session(db, user.id, response, settings)
    return response


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response, db: Db, principal: CurrentPrincipal) -> None:
    end_session(db, principal.session, response)


@router.get("/me")
def me(principal: CurrentPrincipal) -> Me:
    return _me(principal.account, principal.session)


@router.put("/me/preferences")
def set_preferences(
    body: Preferences, principal: CurrentPrincipal, identity_db: IdentityDb, directory: Directory
) -> Preferences:
    user = identity_db.get(User, principal.account.id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in to continue")
    user.theme = body.theme
    identity_db.flush()
    directory.put(Account.of(user))
    return Preferences(theme=user.theme)
