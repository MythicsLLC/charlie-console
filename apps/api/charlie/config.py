"""Runtime configuration, read from environment variables (see .env.example)."""

from functools import lru_cache
from typing import Any, ClassVar, Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from charlie.services.secrets import DEV_KEYRING, Keyring, SecretError

Environment = Literal["local", "test", "dev", "staging", "prod"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: Environment = "local"

    # Two databases (ADR 0005):
    # - DATABASE_URL: PostgreSQL on the Charlie server itself. Sessions and all
    #   customer data (pods, workspaces, workbooks, rules, runs, uploads, audit).
    # - IDENTITY_DATABASE_URL: Neon. Users, roles, SSO links and preferences only.
    database_url: str = "postgresql+psycopg://charlie:charlie@localhost:5432/charlie"
    identity_database_url: str = (
        "postgresql+psycopg://charlie:charlie@localhost:5432/charlie_identity"
    )
    # How long a user record read from Neon is trusted before re-reading. It
    # also bounds how long a deactivation takes to reach live sessions, and is
    # what keeps signed-in users working through a Neon outage.
    user_cache_seconds: int = 60

    # Customer workbooks and generated .dat files (Phase 2 onward).
    files_dir: str = "./data/files"

    # "dev" signs in by picking a seeded user; "oidc" uses the IdP; "clerk" signs
    # in through Clerk. Dev login is refused outside local and test (see the
    # validator below).
    auth_mode: Literal["dev", "oidc", "clerk"] = "dev"
    # Clerk (AUTH_MODE=clerk). The publishable key names the Clerk instance
    # (pk_test_ = its development instance, pk_live_ = production) and must be
    # the one the web app was built with. The secret key reads verified emails
    # from Clerk's Backend API.
    clerk_publishable_key: str | None = None
    clerk_secret_key: str | None = None
    # Set when the browser reaches Clerk through this site (e.g.
    # https://ai.smarterp.com/__clerk) instead of Clerk's own DNS name.
    clerk_proxy_url: str | None = None
    oidc_issuer: str | None = None
    oidc_client_id: str | None = None
    oidc_client_secret: str | None = None
    oidc_redirect_url: str = "http://localhost:5173/api/auth/callback"

    # Signs the short-lived OIDC transaction cookie. Sessions themselves are
    # opaque tokens stored (hashed) in the database.
    session_secret: str = "change-me-local-only"  # noqa: S105
    session_ttl_hours: int = 12
    # Sign-in attempts allowed per client address per window (plan §6).
    login_attempts_per_window: int = 10
    login_window_seconds: int = 300
    cookie_secure: bool = True

    # Where the SPA lives, for post-login redirects.
    web_origin: str = "http://localhost:5173"

    seed_path: str = "../../mockup/data/seed.json"

    # Rule execution (plan §5.3). Rules run in a throwaway schema per run, over
    # a separate connection that logs in as SANDBOX_ROLE: it can only SELECT
    # from that schema, inside a read-only transaction, under a statement
    # timeout, and at most SANDBOX_ROW_CAP findings come back per rule.
    # `python -m charlie.migrate` creates the role and keeps its password in
    # step with SANDBOX_PASSWORD.
    sandbox_password: str = "charlie-sandbox-local"  # noqa: S105
    sandbox_timeout_ms: int = 5_000
    sandbox_row_cap: int = 50

    # Pod service-account passwords are stored encrypted with this keyring
    # (ADR 0007): "v2:<base64 32 bytes>,v1:<base64 32 bytes>". The first key
    # encrypts, every key decrypts. deploy.sh generates it; keep a copy apart
    # from the backups, which hold only ciphertext.
    pod_secret_keys: str = DEV_KEYRING

    # Pushing .dat files into customers' pods (Phase 4.3, plan §9 feature
    # flags). Unset, it follows the environment: on in local, test and dev,
    # off in staging and prod, which have to say so. Setting it either way
    # is final - `HDL_PUSH_ENABLED=false` turns it off in local too.
    #
    # It followed nothing and defaulted to off, and that is worse than it
    # sounds: the value lives in a `.env` copied from the example once, so
    # changing the example changed nothing anybody was running, and every
    # console came up unable to do the thing the Oracle integration is for.
    # A server that has been set up for a customer's instance is a server
    # meant to push to it; one that must not is a production one, and that
    # one is asked.
    #
    # Turning it off freezes every push: queued ones fail at their next step
    # and say why. Pods marked Production need both of these.
    hdl_push_enabled: bool = False
    hdl_push_to_production: bool = False

    # BI Publisher reports (Phase 4.4). A customer's lookups or mandatory
    # fields report runs for ten to fifteen minutes on a busy pod, which is
    # far longer than a request may be held open (ADR 0008): the worker runs
    # the report and the browser polls. This is how long the worker waits for
    # one report before giving up on it, and nothing else waits that long -
    # testing a pod and browsing the catalog keep the short interactive
    # timeout, so a mistyped endpoint still fails in seconds.
    report_timeout_seconds: float = Field(default=900.0, ge=60.0, le=3_600.0)

    # The Claude SQL assistant (plan §5.4). Off until ANTHROPIC_API_KEY is set;
    # the model itself is chosen on the AI assistant page.
    anthropic_api_key: str = ""
    ai_requests_per_hour: int = 30
    ai_timeout_seconds: float = 90.0
    # The NLP tab asks the model again with its own errors, several times.
    # That whole loop has to answer inside nginx's proxy_read_timeout
    # (120s, infra/docker/nginx.conf) or the connection is dropped with
    # the work already paid for, so no new round starts past this.
    ai_rule_budget_seconds: float = Field(default=100.0, ge=10.0, le=110.0)

    # Where pushing to pods is on unless the environment says otherwise.
    # Not `is_local`: a dev server exists to be pushed from.
    PUSHES_BY_DEFAULT: ClassVar[tuple[str, ...]] = ("local", "test", "dev")

    @model_validator(mode="before")
    @classmethod
    def _pushing_follows_the_environment(cls, data: Any) -> Any:
        """Fill in HDL_PUSH_ENABLED when nothing said.

        Before the field is read rather than after it, so "nobody said" and
        "somebody said false" stay different things: an explicit false has to
        keep working, including in local.
        """
        if isinstance(data, dict) and data.get("hdl_push_enabled") is None:
            env = str(data.get("env") or "local").strip().lower()
            data = {**data, "hdl_push_enabled": env in cls.PUSHES_BY_DEFAULT}
        return data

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
            for name in ("database_url", "identity_database_url"):
                if "charlie:charlie@" in getattr(self, name):
                    raise ValueError(f"{name.upper()} still uses the local default password")
            if self.sandbox_password == "charlie-sandbox-local":  # noqa: S105
                raise ValueError("SANDBOX_PASSWORD must be set outside local and test")
            if self.pod_secret_keys == DEV_KEYRING:
                raise ValueError("POD_SECRET_KEYS must be set outside local and test")
        try:
            Keyring.parse(self.pod_secret_keys)
        except SecretError as err:
            raise ValueError(f"POD_SECRET_KEYS is not usable: {err}") from err
        if not self.sandbox_password.replace("-", "").isalnum():
            # It is written into ALTER ROLE ... PASSWORD, which takes no parameters.
            raise ValueError("SANDBOX_PASSWORD may use only letters, digits and dashes")
        if self.auth_mode == "clerk":
            if not (self.clerk_publishable_key and self.clerk_secret_key):
                raise ValueError("AUTH_MODE=clerk needs CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY")
            key_kind = self.clerk_publishable_key.split("_")[1:2]
            secret_kind = self.clerk_secret_key.split("_")[1:2]
            if key_kind != secret_kind:
                raise ValueError(
                    "CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY are from different Clerk instances"
                )
        if self.auth_mode == "oidc" and not (
            self.oidc_issuer and self.oidc_client_id and self.oidc_client_secret
        ):
            raise ValueError("AUTH_MODE=oidc needs OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
