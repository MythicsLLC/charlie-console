"""Every API route, checked for every role (go-live checklist, plan §11).

Walks the app's own route table, so a new endpoint is covered the day it is
added: anonymous callers are refused everywhere but health and sign-in, and a
customer can change nothing. Role-specific allowances are tested per feature.
"""

import re
from collections.abc import Callable
from typing import Any

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from charlie.config import Settings
from charlie.main import create_app
from tests.conftest import Api

PUBLIC = re.compile(
    r"^/api/(health(/.*)?|auth/(config|login|callback|dev-login|clerk)|openapi\.json|docs.*)$"
)
CUSTOMER_MAY_CHANGE = {("PUT", "/api/me/preferences"), ("POST", "/api/auth/logout")}


def _walk(items: list[Any]) -> list[APIRoute]:
    """API routes, through the included-router wrappers FastAPI keeps."""
    found: list[APIRoute] = []
    for item in items:
        if isinstance(item, APIRoute):
            found.append(item)
        elif hasattr(item, "original_router"):
            found += _walk(item.original_router.routes)
    return found


def routes() -> list[tuple[str, str]]:
    app = create_app(Settings(env="test", auth_mode="dev", cookie_secure=False))
    found = []
    for route in _walk(list(app.routes)):
        if route.path.startswith("/api"):
            for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
                found.append((method, route.path))
    return found


def concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "1", path)


def test_the_route_table_is_not_empty() -> None:
    assert len(routes()) > 60


def test_anonymous_callers_are_refused_everywhere_but_health_and_sign_in(
    make_client: Callable[[Settings], TestClient],
) -> None:
    client = make_client(Settings(env="test", auth_mode="dev", cookie_secure=False))
    let_through = []
    for method, path in routes():
        if PUBLIC.match(path):
            continue
        status = client.request(method, concrete(path)).status_code
        if status not in (401, 403):
            let_through.append(f"{method} {path} -> {status}")
    assert let_through == []


def test_a_customer_can_change_nothing(login: Callable[[str], Api]) -> None:
    customer = login("acme.customer")
    allowed = []
    for method, path in routes():
        if method == "GET" or PUBLIC.match(path) or (method, path) in CUSTOMER_MAY_CHANGE:
            continue
        status = customer.send(method, concrete(path), {}).status_code
        if status < 400:
            allowed.append(f"{method} {path} -> {status}")
    assert allowed == []


def test_a_customer_reads_only_their_own_views(login: Callable[[str], Api]) -> None:
    """GETs a customer may make, and nothing else answers them with data."""
    customer = login("acme.customer")
    open_to_customers = {
        "/api/me",
        "/api/uploads",
        "/api/uploads/{upload_id}",
        "/api/dashboard",
        "/api/audit/uploads.csv",
    }
    leaked = []
    for method, path in routes():
        if method != "GET" or PUBLIC.match(path) or path in open_to_customers:
            continue
        status = customer.get(concrete(path)).status_code
        if status < 400:
            leaked.append(f"GET {path} -> {status}")
    assert leaked == []
