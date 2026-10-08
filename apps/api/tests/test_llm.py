"""Asking a model for JSON, whichever provider it belongs to."""

import json
from typing import Any

import httpx2 as httpx
import pytest

from charlie.models import AiModel
from charlie.services import llm

SCHEMA: dict[str, Any] = {"type": "object", "properties": {"sql": {"type": "string"}}}
ANSWER = {"sql": "SELECT 1", "explanation": "ok"}
MESSAGES: list[Any] = [{"role": "user", "content": "write it"}]


def model(provider: str, **kwargs: Any) -> AiModel:
    return AiModel(
        id=1,
        name=f"{provider} model",
        model_id=kwargs.pop("model_id", "m-1"),
        provider=provider,
        base_url=kwargs.pop("base_url", ""),
        headers=kwargs.pop("headers", {}),
        effort="medium",
        max_tokens=4096,
        **kwargs,
    )


class Sent:
    """What the shim posted, so the request's shape can be checked."""

    def __init__(self, payload: dict[str, Any], status: int = 200) -> None:
        self.payload, self.status = payload, status
        self.url, self.headers, self.body = "", {}, {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.url = str(request.url)
        self.headers = dict(request.headers)
        self.body = json.loads(request.content)
        return httpx.Response(self.status, json=self.payload)


def with_transport(monkeypatch: pytest.MonkeyPatch, sent: Sent) -> None:
    transport = httpx.MockTransport(sent)
    original = httpx.Client

    def client(*args: Any, **kwargs: Any) -> Any:
        kwargs["transport"] = transport
        return original(*args, **kwargs)

    monkeypatch.setattr(llm.httpx, "Client", client)


# ------------------------------------------------------------------- OpenAI
def test_an_openai_model_is_asked_and_read(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = Sent(
        {
            "model": "gpt-5",
            "choices": [{"message": {"content": json.dumps(ANSWER)}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 11, "completion_tokens": 7},
        }
    )
    with_transport(monkeypatch, sent)
    reply = llm.ask(model("openai", model_id="gpt-5"), "k", "be brief", MESSAGES, SCHEMA)

    assert sent.url == "https://api.openai.com/v1/chat/completions"
    assert sent.headers["authorization"] == "Bearer k"
    assert sent.body["messages"][0] == {"role": "system", "content": "be brief"}
    assert sent.body["response_format"]["type"] == "json_schema"
    assert json.loads(reply.text) == ANSWER
    assert reply.usage == {"input_tokens": 11, "output_tokens": 7}


# ------------------------------------------------------------------- Gemini
def test_a_gemini_model_is_asked_its_own_way(monkeypatch: pytest.MonkeyPatch) -> None:
    """The model goes in the path, the key in a header, the prompt in
    systemInstruction, and the answer comes back under candidates."""
    sent = Sent(
        {
            "candidates": [
                {
                    "content": {"parts": [{"text": json.dumps(ANSWER)}]},
                    "finishReason": "STOP",
                }
            ],
            "usageMetadata": {"promptTokenCount": 3, "candidatesTokenCount": 5},
        }
    )
    with_transport(monkeypatch, sent)
    reply = llm.ask(model("gemini", model_id="gemini-2.5-flash"), "k", "be brief", MESSAGES, SCHEMA)

    assert sent.url.endswith("/models/gemini-2.5-flash:generateContent")
    assert sent.headers["x-goog-api-key"] == "k"
    assert "authorization" not in sent.headers, "Gemini does not take a bearer"
    assert sent.body["systemInstruction"]["parts"][0]["text"] == "be brief"
    assert sent.body["generationConfig"]["responseSchema"] == SCHEMA
    assert json.loads(reply.text) == ANSWER
    assert reply.usage == {"input_tokens": 3, "output_tokens": 5}


def test_a_base_url_is_used_as_given(monkeypatch: pytest.MonkeyPatch) -> None:
    """So a gateway or a self-hosted endpoint needs no code change."""
    sent = Sent({"choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}]})
    with_transport(monkeypatch, sent)
    llm.ask(model("openai", base_url="https://gw.example/v1/"), "k", "s", MESSAGES, SCHEMA)
    assert sent.url == "https://gw.example/v1/chat/completions"


def test_extra_headers_are_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = Sent({"choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}]})
    with_transport(monkeypatch, sent)
    llm.ask(model("openai", headers={"x-tenant": "acme"}), "k", "s", MESSAGES, SCHEMA)
    assert sent.headers["x-tenant"] == "acme"


# ------------------------------------------------------- reading the answer
def test_a_fenced_answer_is_unwrapped() -> None:
    """A model that wraps its JSON in a code fence has still answered."""
    assert llm.unwrap('```json\n{"sql": "SELECT 1"}\n```') == '{"sql": "SELECT 1"}'
    assert llm.unwrap('{"sql": "SELECT 1"}') == '{"sql": "SELECT 1"}'


@pytest.mark.parametrize(
    ("provider", "payload", "expected"),
    [
        ("openai", {"choices": [{"finish_reason": "length"}]}, "max_tokens"),
        ("openai", {"choices": [{"finish_reason": "content_filter"}]}, "refusal"),
        ("gemini", {"candidates": [{"finishReason": "MAX_TOKENS"}]}, "max_tokens"),
        ("gemini", {"candidates": [{"finishReason": "SAFETY"}]}, "refusal"),
    ],
)
def test_a_cut_off_or_refused_answer_is_named_the_way_assistant_checks_it(
    monkeypatch: pytest.MonkeyPatch, provider: str, payload: dict[str, Any], expected: str
) -> None:
    """`assistant._answer` turns these into the message a person reads, so
    they have to arrive under the names it looks for."""
    sent = Sent(payload)
    with_transport(monkeypatch, sent)
    assert llm.ask(model(provider), "k", "s", MESSAGES, SCHEMA).stop_reason == expected


# ------------------------------------------------------------------- errors
@pytest.mark.parametrize(
    ("status", "code", "says"),
    [
        (401, 503, "API key"),
        (403, 503, "API key"),
        (429, 429, "busy"),
        (404, 503, "active model"),
        (500, 502, "problem answering"),
        (418, 502, "couldn't answer"),
    ],
)
def test_a_providers_refusal_keeps_the_console_s_own_words(
    monkeypatch: pytest.MonkeyPatch, status: int, code: int, says: str
) -> None:
    """The statuses and phrasing `assistant.describe_error` established, so
    the console answers each kind of failure as it always did."""
    sent = Sent({"error": "no"}, status=status)
    with_transport(monkeypatch, sent)
    with pytest.raises(llm.LlmError) as caught:
        llm.ask(model("openai"), "k", "s", MESSAGES, SCHEMA)
    assert caught.value.status_code == code
    assert says in caught.value.message


def test_a_model_with_no_key_is_refused_before_anything_is_sent() -> None:
    with pytest.raises(llm.LlmError) as caught:
        llm.ask(model("openai"), "", "s", MESSAGES, SCHEMA)
    assert caught.value.status_code == 400
    assert "no API key" in caught.value.message


def test_an_unknown_provider_is_refused() -> None:
    with pytest.raises(llm.LlmError) as caught:
        llm.ask(model("wat"), "k", "s", MESSAGES, SCHEMA)
    assert "unknown provider" in caught.value.message


def test_an_error_body_is_never_in_the_message(monkeypatch: pytest.MonkeyPatch) -> None:
    """A provider echoes the request in its errors often enough, and the
    request carries the key."""
    sent = Sent({"error": {"message": "bad key sk-secret-value"}}, status=401)
    with_transport(monkeypatch, sent)
    with pytest.raises(llm.LlmError) as caught:
        llm.ask(model("openai"), "sk-secret-value", "s", MESSAGES, SCHEMA)
    assert "sk-secret-value" not in caught.value.message


# ------------------------------------------------------------ the base URL
@pytest.mark.parametrize(
    "value",
    [
        "https://api.openai.com/v1",
        "http://llm.internal.example/v1",
        "http://10.0.0.5:8000/v1",
        "http://127.0.0.1:11434/v1",
    ],
)
def test_a_self_hosted_or_private_endpoint_is_allowed(value: str) -> None:
    """A model on the same network is the point of the field; refusing those
    would leave only the three public providers."""
    assert llm.check_base_url(value) == value.rstrip("/")


@pytest.mark.parametrize(
    "value",
    [
        "http://169.254.169.254/latest/meta-data",
        "https://metadata.google.internal/computeMetadata/v1",
        "http://100.100.100.200/latest/meta-data",
    ],
)
def test_an_instance_metadata_address_is_refused(value: str) -> None:
    """No model is served from one, and a model pointed at it would have the
    instance's own credentials read back as an answer."""
    with pytest.raises(ValueError, match="instance credentials"):
        llm.check_base_url(value)


@pytest.mark.parametrize(
    ("value", "says"),
    [("ftp://example.com", "http"), ("not a url", "http"), ("https://", "no host")],
)
def test_a_base_url_that_is_not_one_is_refused(value: str, says: str) -> None:
    with pytest.raises(ValueError, match=says):
        llm.check_base_url(value)


def test_an_empty_base_url_means_the_providers_own() -> None:
    assert llm.check_base_url("") == ""
    assert llm.check_base_url("   ") == ""


@pytest.mark.parametrize(
    "value",
    [
        "http://metadata.google.internal./computeMetadata/v1",
        "http://METADATA.GOOGLE.INTERNAL/computeMetadata/v1",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://[::ffff:169.254.169.254]/latest/meta-data",
    ],
)
def test_a_metadata_address_cannot_be_dressed_up(value: str) -> None:
    """A trailing dot is the same name to a resolver, upper case is the same
    name, AWS also answers on IPv6, and an IPv4-mapped address is the same
    address."""
    with pytest.raises(ValueError, match="instance credentials"):
        llm.check_base_url(value)


def test_a_name_that_resolves_to_metadata_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Blocking the names and the literals is not enough: a host an
    administrator controls can simply point at one."""
    monkeypatch.setattr(
        llm.socket,
        "getaddrinfo",
        lambda *a, **k: [(0, 0, 0, "", ("169.254.169.254", 80))],
    )
    with pytest.raises(ValueError, match="instance credentials"):
        llm.check_base_url("https://looks-fine.example/v1")


def test_a_name_that_does_not_resolve_is_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    """A self-hosted endpoint often cannot be looked up from here, and
    failing to resolve is not evidence of anything."""
    import socket as real_socket

    monkeypatch.setattr(
        llm.socket, "getaddrinfo", lambda *a, **k: (_ for _ in ()).throw(real_socket.gaierror())
    )
    assert (
        llm.check_base_url("https://llm.internal.example/v1") == "https://llm.internal.example/v1"
    )


@pytest.mark.parametrize("name", ["Metadata-Flavor", "metadata-flavor", "X-aws-ec2-metadata-token"])
def test_a_metadata_header_is_refused(name: str) -> None:
    """A pasted curl should never carry one, and adding one by hand serves
    nothing but reaching an instance's own credentials."""
    with pytest.raises(ValueError, match="metadata service header"):
        llm.check_headers({name: "Google"})


def test_ordinary_headers_are_kept() -> None:
    assert llm.check_headers({"x-tenant": "acme"}) == {"x-tenant": "acme"}


def test_a_request_does_not_follow_a_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    """A 302 to a metadata address would walk past every check above."""
    seen: dict[str, Any] = {}
    original = llm.httpx.Client

    def client(*args: Any, **kwargs: Any) -> Any:
        seen.update(kwargs)
        kwargs["transport"] = httpx.MockTransport(
            Sent({"choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}]})
        )
        return original(*args, **kwargs)

    monkeypatch.setattr(llm.httpx, "Client", client)
    llm.ask(model("openai"), "k", "s", MESSAGES, SCHEMA)
    assert seen["follow_redirects"] is False
