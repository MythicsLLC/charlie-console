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
from charlie.routers.runs import SandboxLimits, catalog_schema
from charlie.schemas.runs import (
    AiDraft,
    AiIn,
    AiModelIn,
    AiModelOut,
    AiModelPatch,
    AiStatus,
    AiTryOut,
    NlpDraft,
    NlpIn,
    NlpRound,
    SqlVerdict,
)
from charlie.services import assistant, audit, nlp_rules
from charlie.services.rule_schema import Verification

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


def _model(db: Session, model_id: int) -> AiModel:
    model = db.get(AiModel, model_id)
    if model is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Model not found")
    return model


def _free_model_id(db: Session, value: str, besides: int | None = None) -> str:
    """A model is listed once. Two rows for one model id would make "which
    settings are in force" unanswerable."""
    query = select(AiModel.id).where(AiModel.model_id == value)
    if besides is not None:
        query = query.where(AiModel.id != besides)
    if db.scalar(query):
        raise HTTPException(status.HTTP_409_CONFLICT, f"{value} is already in the library")
    return value


@router.post("/models", status_code=status.HTTP_201_CREATED)
def create_model(body: AiModelIn, db: Db, admin: AdminUser, request: Request) -> list[AiModelOut]:
    """Adds a model. Anthropic releases them faster than Charlie ships, so
    this must not need a new build - the id is sent to Claude as given, and
    Try is how you find out whether it was right."""
    fields = body.model_dump()
    _free_model_id(db, fields["model_id"])
    model = AiModel(**fields, created_by=admin.username)
    db.add(model)
    db.flush()
    audit.record(
        db,
        admin,
        "create",
        "ai model",
        model.id,
        after=body.model_dump(mode="json"),
        request=request,
    )
    # The whole library comes back, as it does from a patch: one shape for
    # the page to hold, whichever way the library changed.
    return models(db, admin)


@router.patch("/models/{model_id}")
def update_model(
    model_id: int, body: AiModelPatch, db: Db, admin: AdminUser, request: Request
) -> list[AiModelOut]:
    model = _model(db, model_id)
    before = {"effort": model.effort, "active": model.active, "modelId": model.model_id}
    changes = body.model_dump(exclude_unset=True)
    active = changes.pop("active", None)
    if "model_id" in changes:
        _free_model_id(db, changes["model_id"], model.id)
    if changes.get("effort") is not None:
        # Checked against the id it will have, so renaming a model to a Haiku
        # and setting an effort in one go is refused rather than half-applied.
        wants = changes.get("model_id", model.model_id)
        if not assistant.supports_effort(wants):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{model.name} has no effort setting")
    for field, value in changes.items():
        setattr(model, field, value)
    if active:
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
        after=body.model_dump(mode="json", exclude_unset=True),
        request=request,
    )
    db.flush()
    return models(db, admin)


@router.delete("/models/{model_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_model(model_id: int, db: Db, admin: AdminUser, request: Request) -> None:
    """Removes a model. The active one is kept: deleting it would turn the
    assistant off without saying so, so another is made active first."""
    model = _model(db, model_id)
    if model.active:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{model.name} is the active model. Make another one active first.",
        )
    audit.record(
        db,
        admin,
        "delete",
        "ai model",
        model.id,
        before={"name": model.name, "modelId": model.model_id},
        request=request,
    )
    db.delete(model)


@router.post("/models/{model_id}/try")
def try_model(
    model_id: int, db: Db, admin: AdminUser, client: Client, request: Request
) -> AiTryOut:
    """Asks the model for one trivial rule, with the settings the real call
    sends. Nothing is saved; this is how a newly added model id is proved."""
    global _last_error
    model = _model(db, model_id)
    if client is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Set ANTHROPIC_API_KEY in the server's .env before trying a model.",
        )
    try:
        attempt = assistant.try_model(client, model)
    except (assistant.AssistantError, anthropic.APIError) as err:
        _, message = (
            (err.status_code, err.message)
            if isinstance(err, assistant.AssistantError)
            else assistant.describe_error(err)
        )
        _last_error = message
        audit.record(
            db,
            admin,
            "try ai model",
            "ai model",
            model.id,
            after={"model": model.model_id, "error": message},
            request=request,
        )
        # A refusal is the answer, not a server failure: the page shows it
        # against the row so the id can be corrected.
        return AiTryOut(
            ok=False, model=model.model_id, sql="", explanation="", ms=0, usage={}, error=message
        )
    _last_error = ""
    audit.record(
        db,
        admin,
        "try ai model",
        "ai model",
        model.id,
        after={"model": attempt.model, "ms": attempt.ms, "usage": attempt.usage},
        request=request,
    )
    return AiTryOut(
        ok=attempt.ok,
        model=attempt.model,
        sql=attempt.sql,
        explanation=attempt.explanation,
        ms=attempt.ms,
        usage=attempt.usage,
    )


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


@router.post("/rule")
def write_rule(
    body: NlpIn,
    db: Db,
    user: StaffUser,
    client: Client,
    request: Request,
    limits: SandboxLimits,
    settings: Annotated[Settings, Depends(get_settings)],
) -> NlpDraft:
    """A validation rule from plain English, proved before it is offered.

    Each answer is verified against the component's schema and then run in
    the sandbox against test rows of that schema's own shape. Whatever goes
    wrong is handed back to the same model, with the query it wrote, and it
    tries again - for `rounds` passes. The whole trail comes back so the tab
    can show what was tried, not only what finally worked.

    Nothing is saved. The tab hands the SQL to the rule editor, where it is
    created as a draft and approved like any other rule.
    """
    global _last_error
    model = _active(db)
    if client is None or model is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "The SQL assistant isn't turned on."
        )
    component = db.get(CatalogComponent, body.component_id)
    if component is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That component is not in the catalog")
    # One request is one request, however many rounds it takes inside: the
    # allowance is there to bound what a person can spend, and they asked once.
    if _used_this_hour(db, user.id) >= settings.ai_requests_per_hour:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"That's {settings.ai_requests_per_hour} requests this hour. Try again later.",
        )

    schema = catalog_schema(db, component)
    tester = nlp_rules.Tester(db.get_bind(), schema, limits)  # type: ignore[arg-type]
    rounds: list[NlpRound] = []

    def seen(verdict: Verification, sql: str, explanation: str, served_by: str) -> None:
        rounds.append(
            NlpRound(
                attempt=len(rounds) + 1,
                model=served_by,
                sql=sql,
                explanation=explanation,
                ok=verdict.ok,
                errors=list(verdict.errors),
                findings=tester.findings[len(rounds)]
                if len(rounds) < len(tester.findings)
                else None,
            )
        )

    trail = {"model": model.model_id, "component": component.name, "request": body.request}
    try:
        draft = assistant.generate(
            client,
            model,
            schema,
            body.request,
            check=tester,
            rounds=body.rounds,
            seen=seen,
            budget_seconds=settings.ai_rule_budget_seconds,
        )
    except (assistant.AssistantError, anthropic.APIError) as err:
        code, message = (
            (err.status_code, err.message)
            if isinstance(err, assistant.AssistantError)
            else assistant.describe_error(err)
        )
        _last_error = message
        audit.record(
            db,
            user,
            AUDIT_ACTION,
            "component",
            component.id,
            after={**trail, "error": message, "rounds": len(rounds)},
            request=request,
        )
        db.commit()
        raise HTTPException(code, message) from err

    _last_error = ""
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
            "tested": True,
            "verified": draft.verification.ok,
            "usage": draft.usage,
        },
        request=request,
    )
    return NlpDraft(
        ok=draft.verification.ok,
        sql=draft.sql,
        explanation=draft.explanation,
        model=draft.model,
        rounds=rounds,
        verification=SqlVerdict(
            ok=draft.verification.ok,
            errors=draft.verification.errors,
            warnings=draft.verification.warnings,
            tables=draft.verification.tables,
        ),
        test_rows=tester.rows,
    )
