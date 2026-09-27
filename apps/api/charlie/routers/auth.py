"""Sign-in, sign-out and the current account."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from charlie.auth.deps import CurrentUser, Db, current_session
from charlie.auth.oidc import claims_of, get_oauth
from charlie.auth.sessions import end_session, start_session
from charlie.config import Settings, get_settings
from charlie.models import AuthSession, User
from charlie.schemas.auth import AuthConfig, DevLogin, DevUser, Me, Preferences

router = APIRouter(prefix="/api", tags=["auth"])

SettingsDep = Annotated[Settings, Depends(get_settings)]


def _me(session: AuthSession) -> Me:
    user = session.user
    return Me(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        role=user.role,
        theme=user.theme,
        csrf_token=session.csrf_token,
    )


@router.get("/auth/config")
def auth_config(db: Db, settings: SettingsDep) -> AuthConfig:
    if settings.auth_mode == "oidc":
        return AuthConfig(mode="oidc")
    users = db.scalars(select(User).where(User.active).order_by(User.id))
    return AuthConfig(mode="dev", dev_users=[DevUser.model_validate(u) for u in users])


@router.post("/auth/dev-login")
def dev_login(body: DevLogin, response: Response, db: Db, settings: SettingsDep) -> Me:
    if settings.auth_mode != "dev":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    user = db.scalar(select(User).where(User.username == body.username, User.active))
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown or inactive account")
    return _me(start_session(db, user, response, settings))


@router.get("/auth/login")
async def oidc_login(request: Request, settings: SettingsDep) -> Response:
    if settings.auth_mode != "oidc":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    client = get_oauth(settings).create_client("idp")
    response: Response = await client.authorize_redirect(request, settings.oidc_redirect_url)
    return response


@router.get("/auth/callback")
async def oidc_callback(request: Request, db: Db, settings: SettingsDep) -> Response:
    if settings.auth_mode != "oidc":
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    client = get_oauth(settings).create_client("idp")
    claims = claims_of(await client.authorize_access_token(request))
    subject, email = claims.get("sub"), claims.get("email")

    user = db.scalar(select(User).where(User.idp_subject == subject)) if subject else None
    if user is None and email and claims.get("email_verified", True):
        # First SSO sign-in: an administrator provisioned this person by email.
        unlinked = select(User).where(User.email == email.lower(), User.idp_subject.is_(None))
        user = db.scalar(unlinked)
        if user is not None:
            user.idp_subject = subject
    if user is None or not user.active:
        return RedirectResponse(f"{settings.web_origin}/login?error=not_provisioned", 303)

    response = RedirectResponse(f"{settings.web_origin}/", 303)
    start_session(db, user, response, settings)
    return response


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    response: Response, db: Db, session: Annotated[AuthSession, Depends(current_session)]
) -> None:
    end_session(db, session, response)


@router.get("/me")
def me(session: Annotated[AuthSession, Depends(current_session)]) -> Me:
    return _me(session)


@router.put("/me/preferences")
def set_preferences(body: Preferences, user: CurrentUser) -> Preferences:
    user.theme = body.theme
    return Preferences(theme=user.theme)
