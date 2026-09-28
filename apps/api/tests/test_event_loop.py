"""No `async def` route may use a database session directly.

Sessions make blocking calls. In an `async def` endpoint they stall the event
loop, and with it every other request's commit; concurrent uploads deadlocked
that way. Blocking work belongs in plain `def` endpoints (FastAPI runs those
on a worker thread) or behind run_in_threadpool.
"""

import inspect
from collections.abc import Callable, Iterator
from typing import Any

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute

from charlie.db import get_db, get_identity_db
from charlie.main import create_app

# Routes that await something first and then hand their DB work to a thread.
OFFLOADED = {"oidc_callback"}


def calls(dependant: Dependant) -> Iterator[Callable[..., Any]]:
    for sub in dependant.dependencies:
        if sub.call is not None:
            yield sub.call
        yield from calls(sub)


def api_routes(routes: list[Any]) -> Iterator[APIRoute]:
    """Every APIRoute, looking inside included routers (FastAPI wraps them)."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        inner = getattr(route, "original_router", None)
        if inner is not None:
            yield from api_routes(list(inner.routes))


def test_the_walk_sees_every_router() -> None:
    paths = {r.path for r in api_routes(list(create_app().routes))}
    assert "/api/workspaces/{workspace_id}/business-objects/{bo_id}/workbook" in paths
    assert "/api/auth/callback" in paths


def test_async_routes_do_not_block_on_the_database() -> None:
    offenders = []
    for route in api_routes(list(create_app().routes)):
        if not inspect.iscoroutinefunction(route.endpoint):
            continue
        if route.endpoint.__name__ in OFFLOADED:
            continue
        if {get_db, get_identity_db} & set(calls(route.dependant)):
            offenders.append(f"{route.methods} {route.path}")
    assert offenders == []
