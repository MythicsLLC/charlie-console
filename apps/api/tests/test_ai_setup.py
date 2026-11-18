"""Configuring a model from the console: its provider, its endpoint, its key.

The library takes whichever model an administrator wants, so all of its setup
is entered here rather than in the server's environment.
"""

import json
from collections.abc import Callable
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import AiModel, AiModelSecret, AiSwitches, AuditEvent
from tests.conftest import Api

GEMINI = {
    "name": "Gemini Flash",
    "modelId": "gemini-2.5-flash",
    "role": "Quick rules",
    "category": "drafting",
    "effort": "medium",
    "maxTokens": 8000,
    "provider": "gemini",
    "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
    "apiKey": "AIza-the-secret",
    "headers": {"x-tenant": "acme"},
}

CURL = (
    "curl https://api.openai.com/v1/chat/completions "
    '-H "Authorization: Bearer sk-openai-secret" '
    "-d '" + json.dumps({"model": "gpt-5", "max_tokens": 2048}) + "'"
)


def test_a_model_of_any_provider_is_added_from_the_console(
    login: Callable[[str], Api], app_db: Session
) -> None:
    admin = login("admin")
    made = admin.send("POST", "/api/ai/models", GEMINI)
    assert made.status_code == 201, made.text

    row = next(m for m in made.json() if m["modelId"] == "gemini-2.5-flash")
    assert row["provider"] == "gemini"
    assert row["baseUrl"] == "https://generativelanguage.googleapis.com/v1beta"
    assert row["headers"] == {"x-tenant": "acme"}
    assert row["keySet"] is True, "the console says a key is stored"
    assert "apiKey" not in row, "but never gives it back"


def test_the_key_is_sealed_and_never_leaves_the_server(
    login: Callable[[str], Api], app_db: Session
) -> None:
    """The reason pod secrets have their own table: no model row, no API
    model and no audit snapshot carries it."""
    admin = login("admin")
    assert admin.send("POST", "/api/ai/models", GEMINI).status_code == 201

    model = app_db.scalars(select(AiModel).where(AiModel.model_id == "gemini-2.5-flash")).one()
    secret = app_db.scalars(select(AiModelSecret).where(AiModelSecret.model_id == model.id)).one()
    assert b"AIza-the-secret" not in secret.ciphertext, "sealed, not stored"

    listed = json.dumps(admin.get("/api/ai/models").json())
    assert "AIza-the-secret" not in listed

    events = app_db.scalars(select(AuditEvent).where(AuditEvent.entity == "ai model")).all()
    assert all("AIza-the-secret" not in json.dumps(e.after or {}) for e in events)


def test_a_key_can_be_replaced_without_being_read(
    login: Callable[[str], Api], app_db: Session
) -> None:
    admin = login("admin")
    made = admin.send("POST", "/api/ai/models", GEMINI).json()
    model_id = next(m["id"] for m in made if m["modelId"] == "gemini-2.5-flash")

    changed = admin.send("PATCH", f"/api/ai/models/{model_id}", {"apiKey": "AIza-a-new-one"})
    assert changed.status_code == 200
    row = next(m for m in changed.json() if m["id"] == model_id)
    assert row["keySet"] is True
    assert "AIza-a-new-one" not in json.dumps(changed.json())


def test_a_base_url_that_serves_credentials_is_refused(login: Callable[[str], Api]) -> None:
    """No model is served from a cloud's metadata address, and one pointed
    there would have the instance's own credentials read back as an answer."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/ai/models",
        {**GEMINI, "modelId": "g-2", "baseUrl": "http://169.254.169.254/latest"},
    )
    assert refused.status_code == 422, refused.text


def test_a_self_hosted_endpoint_is_allowed(login: Callable[[str], Api]) -> None:
    """A model on the same network is the point of the field."""
    admin = login("admin")
    made = admin.send(
        "POST",
        "/api/ai/models",
        {
            **GEMINI,
            "modelId": "local-1",
            "provider": "openai",
            "baseUrl": "http://10.0.0.5:8000/v1",
        },
    )
    assert made.status_code == 201, made.text


# -------------------------------------------------------------- the curl box
def test_a_pasted_curl_fills_the_form(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    out = admin.send("POST", "/api/ai/models/parse-curl", {"command": CURL})
    assert out.status_code == 200, out.text
    body = out.json()
    assert body["provider"] == "openai"
    assert body["baseUrl"] == "https://api.openai.com/v1/chat/completions"
    assert body["modelId"] == "gpt-5"
    assert body["maxTokens"] == 2048
    assert body["apiKey"] == "sk-openai-secret"
    assert set(body["found"]) == {"url", "provider", "model", "max tokens", "API key"}


def test_a_curl_that_cannot_be_read_says_why(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    out = admin.send("POST", "/api/ai/models/parse-curl", {"command": "wget https://example.com"})
    assert out.status_code == 400
    assert "curl" in out.json()["detail"]


def test_only_an_administrator_configures_a_model(login: Callable[[str], Api]) -> None:
    analyst = login("user")
    assert analyst.send("POST", "/api/ai/models", GEMINI).status_code == 403
    assert analyst.send("POST", "/api/ai/models/parse-curl", {"command": CURL}).status_code == 403


def test_parsing_a_curl_saves_nothing(login: Callable[[str], Api], app_db: Session) -> None:
    """It fills the form; the administrator presses Save as usual."""
    admin = login("admin")
    before = len(app_db.scalars(select(AiModel)).all())
    admin.send("POST", "/api/ai/models/parse-curl", {"command": CURL})
    app_db.expire_all()
    assert len(app_db.scalars(select(AiModel)).all()) == before


def _names(rows: list[dict[str, Any]]) -> list[str]:
    return [row["modelId"] for row in rows]


# ------------------------------------------------ what the editor offers


def test_the_editor_offers_neither_until_an_administrator_says_so(
    login: Callable[[str], Api],
) -> None:
    """Both switches start off, which is what the build they replace did: an
    install that upgrades into this release offers no more than it did."""
    status = login("admin").send("GET", "/api/ai/status").json()
    assert status["nlpEnabled"] is False
    assert status["promptEnabled"] is False


def test_each_switch_is_turned_on_by_itself(login: Callable[[str], Api]) -> None:
    """They are different decisions. Describing a rule spends the customer's
    own key; the copied brief goes to an assistant the author brought."""
    admin = login("admin")

    on = admin.send("PATCH", "/api/ai/switches", {"nlpEnabled": True})
    assert on.status_code == 200, on.text
    assert on.json()["nlpEnabled"] is True
    assert on.json()["promptEnabled"] is False, "the other one was not asked about"

    both = admin.send("PATCH", "/api/ai/switches", {"promptEnabled": True}).json()
    assert both["nlpEnabled"] is True, "and is left where it was"
    assert both["promptEnabled"] is True
    assert admin.send("GET", "/api/ai/status").json()["nlpEnabled"] is True


def test_a_switch_is_turned_off_again(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    admin.send("PATCH", "/api/ai/switches", {"nlpEnabled": True, "promptEnabled": True})
    off = admin.send("PATCH", "/api/ai/switches", {"nlpEnabled": False}).json()
    assert off["nlpEnabled"] is False
    assert off["promptEnabled"] is True


def test_reading_the_status_writes_nothing(login: Callable[[str], Api], app_db: Session) -> None:
    """Every request here commits, so a status read that made its own row
    would be a GET that writes - and one a read replica could not serve."""
    login("admin").send("GET", "/api/ai/status")
    app_db.expire_all()
    assert app_db.get(AiSwitches, 1) is None


def test_only_an_administrator_says_what_the_editor_offers(login: Callable[[str], Api]) -> None:
    analyst = login("user")
    assert analyst.send("PATCH", "/api/ai/switches", {"nlpEnabled": True}).status_code == 403
    # Reading is staff's: the rule editor asks the same endpoint everybody
    # else does to find out what it may draw.
    assert analyst.send("GET", "/api/ai/status").status_code == 200


def test_the_change_is_on_the_audit_trail(login: Callable[[str], Api], app_db: Session) -> None:
    """An API key the customer pays for starts being spent on every attempt,
    so who said so and when is a fact somebody will want back."""
    admin = login("admin")
    admin.send("PATCH", "/api/ai/switches", {"nlpEnabled": True})
    app_db.expire_all()

    event = app_db.scalars(
        select(AuditEvent).where(AuditEvent.entity == "ai switches").order_by(AuditEvent.id.desc())
    ).first()
    assert event is not None
    assert event.action == "update"
    assert event.before == {"nlpEnabled": False, "promptEnabled": False}
    assert event.after == {"nlpEnabled": True, "promptEnabled": False}
