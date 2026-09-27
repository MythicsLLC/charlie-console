"""Runtime configuration, read from environment variables (see .env.example)."""

from functools import lru_cache
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["local", "test", "dev", "staging", "prod"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: Environment = "local"
    database_url: str = "postgresql+psycopg://charlie:charlie@localhost:5432/charlie"

    # "dev" signs in by picking a seeded user; "oidc" uses the IdP. Dev login is
    # refused outside local and test (see the validator below).
    auth_mode: Literal["dev", "oidc"] = "dev"
    oidc_issuer: str | None = None
    oidc_client_id: str | None = None
    oidc_client_secret: str | None = None
    oidc_redirect_url: str = "http://localhost:5173/api/auth/callback"

    # Signs the short-lived OIDC transaction cookie. Sessions themselves are
    # opaque tokens stored (hashed) in the database.
    session_secret: str = "change-me-local-only"  # noqa: S105
    session_ttl_hours: int = 12
    cookie_secure: bool = True

    # Where the SPA lives, for post-login redirects.
    web_origin: str = "http://localhost:5173"

    seed_path: str = "../../mockup/data/seed.json"

    @property
    def is_local(self) -> bool:
        return self.env in ("local", "test")

    @model_validator(mode="after")
    def _guard_production(self) -> "Settings":
        if not self.is_local:
            if self.auth_mode == "dev":
                raise ValueError("AUTH_MODE=dev is only allowed when ENV is local or test")
            if self.session_secret == "change-me-local-only":  # noqa: S105
                raise ValueError("SESSION_SECRET must be set outside local and test")
            if not self.cookie_secure:
                raise ValueError("COOKIE_SECURE must be true outside local and test")
        if self.auth_mode == "oidc" and not (
            self.oidc_issuer and self.oidc_client_id and self.oidc_client_secret
        ):
            raise ValueError("AUTH_MODE=oidc needs OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
