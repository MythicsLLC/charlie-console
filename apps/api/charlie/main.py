"""Application factory. Run locally with `uv run uvicorn charlie.main:app --reload`."""

from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.sessions import SessionMiddleware

from charlie.auth.directory import UserDirectory
from charlie.config import Settings, get_settings
from charlie.routers import (
    ai,
    audit,
    auth,
    catalog,
    collection,
    dat,
    health,
    journey,
    overview,
    pods,
    reports,
    rules,
    runs,
    templates,
    uploads,
    users,
    workspaces,
)
from charlie.services import registry

# The API only ever returns JSON or redirects, so it can refuse everything else.
SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    app = FastAPI(
        title="Mythics HDL Console API",
        version="0.1.0",
        docs_url="/api/docs" if settings.is_local else None,
        # The schema is published for local tooling only; production hides it.
        openapi_url="/api/openapi.json" if settings.is_local else None,
    )
    app.dependency_overrides[get_settings] = lambda: settings
    app.state.directory = UserDirectory(settings.user_cache_seconds)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError) -> JSONResponse:
        """FastAPI's 422, without echoing what was sent: a refused value may be
        a password (pydantic reports even a SecretStr's input verbatim)."""
        errors = [{k: v for k, v in e.items() if k != "input"} for e in exc.errors()]
        return JSONResponse({"detail": jsonable_encoder(errors)}, status_code=422)

    @app.exception_handler(registry.NoFlexSlot)
    async def no_slot(request: Request, exc: Exception) -> JSONResponse:
        """A component has fifteen flexfield slots and this one wants a
        sixteenth. The exception already carries the sentence to read; what it
        never carried was a status, so it reached the analyst as a 500 from
        whichever endpoint happened to ask for the column."""
        return JSONResponse({"detail": str(exc)}, status_code=409)

    # Only holds the OIDC state/nonce/PKCE verifier during the login round trip.
    app.add_middleware(
        SessionMiddleware,
        secret_key=settings.session_secret,
        session_cookie="charlie_oidc",
        max_age=600,
        same_site="lax",
        https_only=settings.cookie_secure,
    )

    @app.middleware("http")
    async def security_headers(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        if not request.url.path.startswith("/api/docs"):
            response.headers.update(SECURITY_HEADERS)
        if not settings.is_local:
            response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        return response

    for module in (
        health,
        auth,
        overview,
        pods,
        catalog,
        templates,
        collection,
        workspaces,
        journey,
        dat,
        uploads,
        reports,
        audit,
        users,
        rules,
        runs,
        ai,
    ):
        app.include_router(module.router)
    return app


app = create_app()
