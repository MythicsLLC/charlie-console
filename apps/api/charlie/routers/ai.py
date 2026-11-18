"""The Claude SQL assistant: write a rule's SQL from a plain-English request,
and (for administrators) choose which model does it.

Every request is audited with its prompt and answer, and each person may make
AI_REQUESTS_PER_HOUR of them. Without ANTHROPIC_API_KEY the assistant is off:
the endpoints answer 503 and the rule editor hides "Describe it".
"""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.config import Settings, get_settings
from charlie.models import AiModel, AiSwitches, AuditEvent, CatalogComponent
from charlie.routers.runs import SandboxLimits, catalog_schema
from charlie.schemas.runs import (
    AiDraft,
    AiIn,
    AiModelIn,
    AiModelOut,
    AiModelPatch,
    AiStatus,
    AiSwitchesIn,
    AiTryOut,
    CurlIn,
    CurlOut,
    NlpDraft,
    NlpIn,
    NlpRound,
    SqlVerdict,
)
from charlie.services import assistant, audit, curl, llm, nlp_rules, secrets
from charlie.services.rule_schema import Verification

router = APIRouter(prefix="/api/ai", tags=["ai"])

AUDIT_ACTION = "ai sql"
# The most recent failure, for the status panel. Per process, and only ever a
# message written by describe_error(): never a key or a prompt.
_last_error = ""


def get_key(
    settings: Annotated[Settings, Depends(get_settings)],
) -> Callable[[AiModel], str]:
    """A model's API key, revealed from its sealed row.

    ANTHROPIC_API_KEY stays a fallback for an Anthropic model that has none
    of its own, so an install working before this release keeps working.
    Every other provider must carry its own: a Gemini model reaching for an
    Anthropic key would be absurd, and two places to look for a credential is
    one too many.

    Tests override this dependency, as they overrode the client before.
    """

    keyring = secrets.get_keyring(settings)

    def key_for(model: AiModel) -> str:
        try:
            own = secrets.reveal_model_key(keyring, model)
        except secrets.SecretError:
            return ""
        if own:
            return own
        # Only for a model still pointed at Anthropic's own endpoint. A model
        # carrying a base_url is pointed somewhere an administrator chose, and
        # handing the server's key to that address would turn "configure a
        # model" into "read ANTHROPIC_API_KEY".
        if model.provider == llm.ANTHROPIC and not model.base_url:
            return settings.anthropic_api_key
        return ""

    return key_for


KeyFor = Annotated[Callable[[AiModel], str], Depends(get_key)]


def _out(model: AiModel) -> AiModelOut:
    out = AiModelOut.model_validate(model)
    out.supports_effort = assistant.supports_effort(model.model_id)
    out.key_set = model.key_set
    return out


def _active(db: Session) -> AiModel | None:
    return db.scalar(select(AiModel).where(AiModel.active))


def _switches(db: Session) -> AiSwitches | None:
    """What the rule editor offers, or None where nobody has said yet. An
    install that has never opened the page has no row, and no row reads as
    both off - which is what the build these replace did. Reading does not
    make one: every request here commits, and a GET that writes a row is a
    GET that cannot be served from a replica."""
    return db.get(AiSwitches, 1)


@router.get("/status")
def ai_status(
    db: Db, user: StaffUser, key_for: KeyFor, settings: Annotated[Settings, Depends(get_settings)]
) -> AiStatus:
    active = _active(db)
    # The key belongs to the model now, so the assistant is on or off per
    # model rather than per server.
    keyed = bool(active and key_for(active))
    if active is None:
        note = "Add a model and make it active to turn the assistant on."
    elif not keyed:
        note = f"Off: {active.name} has no API key. Set one on the model."
    else:
        note = f"On: {active.name} writes the SQL."
    offers = _switches(db)
    return AiStatus(
        configured=keyed,
        api_key_set=keyed,
        note=note,
        last_error=_last_error,
        active_model=active.model_id if active else "",
        requests_per_hour=settings.ai_requests_per_hour,
        nlp_enabled=bool(offers and offers.nlp_enabled),
        prompt_enabled=bool(offers and offers.prompt_enabled),
    )


@router.patch("/switches")
def set_switches(
    body: AiSwitchesIn,
    db: Db,
    admin: AdminUser,
    request: Request,
    key_for: KeyFor,
    settings: Annotated[Settings, Depends(get_settings)],
) -> AiStatus:
    """Turns the rule editor's two offers on or off.

    Describing a rule spends the customer's own API key on every attempt, and
    the brief the Copy prompt button hands over goes to an assistant this
    server has never been told about - so both are the administrator's answer
    to give, and neither is one the console decides for them. Only what the
    body names is changed, and the whole status comes back, because the page
    showing these switches is the page showing the assistant's state.
    """
    offers = _switches(db)
    if offers is None:
        # The first answer anybody has given. Written here, where somebody
        # is answering, rather than on every read of the status.
        offers = AiSwitches(id=1, nlp_enabled=False, prompt_enabled=False)
        db.add(offers)
    before = {"nlpEnabled": offers.nlp_enabled, "promptEnabled": offers.prompt_enabled}
    changes = body.model_dump(exclude_unset=True)
    for field, value in changes.items():
        if value is not None:
            setattr(offers, field, value)
    offers.changed_by = admin.username
    offers.changed_at = datetime.now(UTC)
    audit.record(
        db,
        admin,
        "update",
        "ai switches",
        offers.id,
        before=before,
        after={"nlpEnabled": offers.nlp_enabled, "promptEnabled": offers.prompt_enabled},
        request=request,
    )
    db.flush()
    return ai_status(db, admin, key_for, settings)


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
def create_model(
    body: AiModelIn,
    db: Db,
    admin: AdminUser,
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> list[AiModelOut]:
    """Adds a model. Anthropic releases them faster than Charlie ships, so
    this must not need a new build - the id is sent to Claude as given, and
    Try is how you find out whether it was right."""
    fields = body.model_dump()
    key = fields.pop("api_key", None)
    _free_model_id(db, fields["model_id"])
    model = AiModel(**fields, created_by=admin.username)
    db.add(model)
    db.flush()  # the model has an id, which its key is sealed against
    if key is not None:
        secrets.store_model_key(
            db, secrets.get_keyring(settings), model, key.get_secret_value(), admin.username
        )
    audit.record(
        db,
        admin,
        "create",
        "ai model",
        model.id,
        after=body.model_dump(mode="json", exclude={"api_key"}),
        request=request,
    )
    # The whole library comes back, as it does from a patch: one shape for
    # the page to hold, whichever way the library changed.
    return models(db, admin)


@router.patch("/models/{model_id}")
def update_model(
    model_id: int,
    body: AiModelPatch,
    db: Db,
    admin: AdminUser,
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> list[AiModelOut]:
    model = _model(db, model_id)
    before = {"effort": model.effort, "active": model.active, "modelId": model.model_id}
    changes = body.model_dump(exclude_unset=True)
    active = changes.pop("active", None)
    key = changes.pop("api_key", None)
    if key is not None:
        secrets.store_model_key(
            db, secrets.get_keyring(settings), model, key.get_secret_value(), admin.username
        )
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
        after=body.model_dump(mode="json", exclude_unset=True, exclude={"api_key"}),
        request=request,
    )
    db.flush()
    return models(db, admin)


@router.post("/models/parse-curl")
def parse_curl(body: CurlIn, admin: AdminUser) -> CurlOut:
    """A pasted curl read into the model form.

    Every provider's documentation opens with one, so this saves taking it
    apart by hand. Nothing is saved: what comes back fills the form, and the
    administrator presses Save as usual.
    """
    try:
        out = curl.parse(body.command)
    except curl.CurlError as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err
    try:
        base = llm.check_base_url(out.url)
    except ValueError as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err
    return CurlOut(
        provider=out.provider or "anthropic",
        base_url=base,
        model_id=out.model_id,
        max_tokens=out.max_tokens,
        api_key=out.api_key,
        headers=out.headers,
        found=out.found,
    )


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


@router.post("/models/{model_id}/try", response_model=AiTryOut)
def try_model(
    model_id: int, db: Db, admin: AdminUser, key_for: KeyFor, request: Request
) -> AiTryOut | JSONResponse:
    """Asks the model for one trivial rule, with the settings the real call
    sends. Nothing is saved; this is how a newly added model id is proved."""
    global _last_error
    model = _model(db, model_id)
    if not key_for(model):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"{model.name} has no API key. Set one on the model before trying it.",
        )
    try:
        attempt = assistant.try_model(key_for(model), model)
    except (assistant.AssistantError, llm.LlmError) as err:
        message = err.message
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
        # The page shows the reason against the row so the id can be
        # corrected. It goes back with the provider's status, though, not a
        # 200: a failed try is a failed request, and the browser's network tab
        # should show it as one. `detail` carries the reason the way every
        # other refusal does; the rest is the answer the dialog draws.
        failed = AiTryOut(
            ok=False, model=model.model_id, sql="", explanation="", ms=0, usage={}, error=message
        )
        return JSONResponse(
            status_code=err.status_code,
            content={"detail": message, **failed.model_dump(by_alias=True)},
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
    key_for: KeyFor,
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> AiDraft:
    global _last_error
    model = _active(db)
    if model is None or not key_for(model):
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
        draft = assistant.generate(
            key_for(model), model, catalog_schema(db, component), body.request
        )
    except (assistant.AssistantError, llm.LlmError) as err:
        code, message = err.status_code, err.message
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
    key_for: KeyFor,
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
    if model is None or not key_for(model):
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
            key_for(model),
            model,
            schema,
            body.request,
            check=tester,
            rounds=body.rounds if body.rounds is not None else model.attempts,
            seen=seen,
            budget_seconds=settings.ai_rule_budget_seconds,
        )
    except (assistant.AssistantError, llm.LlmError) as err:
        code, message = err.status_code, err.message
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
