"""The Claude SQL assistant: write a rule's SQL from a plain-English request,
and (for administrators) choose which model does it.

Every request is audited with its prompt and answer, and each person may make
AI_REQUESTS_PER_HOUR of them. Without ANTHROPIC_API_KEY the assistant is off:
the endpoints answer 503 and the rule editor hides "Describe it".
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Annotated

import anthropic
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.config import Settings, get_settings
from charlie.models import AiModel, AuditEvent, CatalogComponent
from charlie.routers.runs import catalog_schema
from charlie.schemas.runs import AiDraft, AiIn, AiModelOut, AiModelPatch, AiStatus, SqlVerdict
from charlie.services import assistant, audit

router = APIRouter(prefix="/api/ai", tags=["ai"])

AUDIT_ACTION = "ai sql"
# The most recent failure, for the status panel. Per process, and only ever a
# message written by describe_error(): never a key or a prompt.
_last_error = ""


def get_client(
    settings: Annotated[Settings, Depends(get_settings)],
) -> Iterator[anthropic.Anthropic | None]:
    """The Anthropic client, or None when no key is configured. Tests
    override this dependency with a stand-in."""
    if not settings.anthropic_api_key:
        yield None
        return
    client = anthropic.Anthropic(
        api_key=settings.anthropic_api_key,
        timeout=settings.ai_timeout_seconds,
        max_retries=2,
    )
    try:
        yield client
    finally:
        client.close()


Client = Annotated[anthropic.Anthropic | None, Depends(get_client)]


def _out(model: AiModel) -> AiModelOut:
    out = AiModelOut.model_validate(model)
    out.supports_effort = assistant.supports_effort(model.model_id)
    return out


def _active(db: Session) -> AiModel | None:
    return db.scalar(select(AiModel).where(AiModel.active))


@router.get("/status")
def ai_status(
    db: Db, user: StaffUser, client: Client, settings: Annotated[Settings, Depends(get_settings)]
) -> AiStatus:
    active = _active(db)
    if client is None:
        note = "Off: set ANTHROPIC_API_KEY in the server's .env to turn it on."
    elif active is None:
        note = "Pick a model below to turn it on."
    else:
        note = f"On: {active.name} writes the SQL."
    return AiStatus(
        configured=client is not None and active is not None,
        api_key_set=client is not None,
        note=note,
        last_error=_last_error,
        active_model=active.model_id if active else "",
        requests_per_hour=settings.ai_requests_per_hour,
    )


@router.get("/models")
def models(db: Db, user: StaffUser) -> list[AiModelOut]:
    return [_out(m) for m in db.scalars(select(AiModel).order_by(AiModel.id))]


@router.patch("/models/{model_id}")
def update_model(
    model_id: int, body: AiModelPatch, db: Db, admin: AdminUser, request: Request
) -> list[AiModelOut]:
    model = db.get(AiModel, model_id)
    if model is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Model not found")
    before = {"effort": model.effort, "active": model.active}
    if body.effort is not None:
        if not assistant.supports_effort(model.model_id):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{model.name} has no effort setting")
        model.effort = body.effort
    if body.active:
        for other in db.scalars(select(AiModel).where(AiModel.active, AiModel.id != model.id)):
            other.active = False
        db.flush()  # one active model at a time
        model.active = True
    audit.record(
        db,
        admin,
        "update",
        "ai model",
        model.id,
        before=before,
        after={"effort": model.effort, "active": model.active},
        request=request,
    )
    db.flush()
    return models(db, admin)


def _used_this_hour(db: Session, user_id: int) -> int:
    since = datetime.now(UTC) - timedelta(hours=1)
    return int(
        db.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.action == AUDIT_ACTION,
                AuditEvent.actor_id == user_id,
                AuditEvent.at >= since,
            )
        )
        or 0
    )


@router.post("/sql")
def write_sql(
    body: AiIn,
    db: Db,
    user: StaffUser,
    client: Client,
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> AiDraft:
    global _last_error
    model = _active(db)
    if client is None or model is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "The SQL assistant isn't turned on."
        )
    component = db.get(CatalogComponent, body.component_id)
    if component is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That component is not in the catalog")
    if _used_this_hour(db, user.id) >= settings.ai_requests_per_hour:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"That's {settings.ai_requests_per_hour} requests this hour. Try again later.",
        )

    trail = {"model": model.model_id, "component": component.name, "request": body.request}
    try:
        draft = assistant.generate(client, model, catalog_schema(db, component), body.request)
    except (assistant.AssistantError, anthropic.APIError) as err:
        code, message = (
            (err.status_code, err.message)
            if isinstance(err, assistant.AssistantError)
            else assistant.describe_error(err)
        )
        _last_error = message
        # The attempt counts against the hour, and is kept, even though it failed.
        audit.record(
            db,
            user,
            AUDIT_ACTION,
            "component",
            component.id,
            after={**trail, "error": message},
            request=request,
        )
        db.commit()
        raise HTTPException(code, message) from err

    _last_error = ""
    verdict = SqlVerdict(
        ok=draft.verification.ok,
        errors=draft.verification.errors,
        warnings=draft.verification.warnings,
        tables=draft.verification.tables,
    )
    audit.record(
        db,
        user,
        AUDIT_ACTION,
        "component",
        component.id,
        after={
            **trail,
            "servedBy": draft.model,
            "sql": draft.sql,
            "explanation": draft.explanation,
            "rounds": draft.rounds,
            "verified": draft.verification.ok,
            "usage": draft.usage,
        },
        request=request,
    )
    return AiDraft(
        sql=draft.sql,
        explanation=draft.explanation,
        model=draft.model,
        rounds=draft.rounds,
        verification=verdict,
    )
