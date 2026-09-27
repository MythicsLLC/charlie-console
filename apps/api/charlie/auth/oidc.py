"""OIDC (authorization code + PKCE) through Authlib.

Authlib keeps the state, nonce and PKCE verifier in Starlette's signed session
cookie for the few seconds of the round trip; the app session is created only
after the ID token is verified.
"""

from typing import Any

from authlib.integrations.starlette_client import OAuth

from charlie.config import Settings

_oauth: OAuth | None = None


def get_oauth(settings: Settings) -> OAuth:
    global _oauth
    if _oauth is None:
        _oauth = OAuth()
        _oauth.register(
            name="idp",
            server_metadata_url=f"{settings.oidc_issuer}/.well-known/openid-configuration",
            client_id=settings.oidc_client_id,
            client_secret=settings.oidc_client_secret,
            client_kwargs={"scope": "openid email profile", "code_challenge_method": "S256"},
        )
    return _oauth


def claims_of(token: dict[str, Any]) -> dict[str, Any]:
    userinfo = token.get("userinfo") or {}
    return dict(userinfo)
