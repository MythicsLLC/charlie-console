"""Asking a model for JSON, whichever provider it belongs to."""

import json
from typing import Any

import httpx as genai_httpx
import httpx2 as httpx
import pytest
from google.genai import errors as genai_errors
from google.genai._gaos.lib.compat_errors import APIConnectionError as GeminiConnectionError
from google.genai._gaos.lib.compat_errors import APIError as GeminiApiError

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
class FakeUsage:
    def __init__(self) -> None:
        self.total_input_tokens, self.total_output_tokens = 3, 5


class FakeInteraction:
    """What `client.interactions.create` answers with, as far as this reads it."""

    def __init__(self, text: str, status: str = "completed") -> None:
        self.output_text, self.status = text, status
        self.model, self.usage = "gemini-2.5-flash", FakeUsage()


class FakeInteractions:
    def __init__(self, answer: Any) -> None:
        self.answer, self.body = answer, {}

    def create(self, **body: Any) -> Any:
        self.body = body
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


class FakeGemini:
    """A stand-in for the SDK client, put in through the `gemini_client` seam."""

    def __init__(self, answer: Any) -> None:
        self.interactions = FakeInteractions(answer)
        self.key, self.base, self.headers = "", "", {}


def with_gemini(monkeypatch: pytest.MonkeyPatch, answer: Any) -> FakeGemini:
    fake = FakeGemini(answer)

    def seam(key: str, base: str, headers: dict[str, str]) -> Any:
        fake.key, fake.base, fake.headers = key, base, headers
        return fake

    monkeypatch.setattr(llm, "gemini_client", seam)
    return fake


def test_a_gemini_model_is_asked_through_the_interactions_api(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Google is asked through its own SDK, not by hand: generateContent with
    a responseSchema refused the schema the assistant asks for, and all the
    console could say about the 400 was that Gemini couldn't answer."""
    fake = with_gemini(monkeypatch, FakeInteraction(json.dumps(ANSWER)))
    reply = llm.ask(model("gemini", model_id="gemini-2.5-flash"), "k", "be brief", MESSAGES, SCHEMA)

    body = fake.interactions.body
    assert fake.key == "k"
    assert body["model"] == "gemini-2.5-flash"
    assert body["system_instruction"] == "be brief"
    assert body["input"] == "write it"
    # Where the Interactions API keeps responseMimeType and responseSchema.
    assert body["response_format"] == {
        "type": "text",
        "mime_type": "application/json",
        "schema": SCHEMA,
    }
    assert body["generation_config"] == {"max_output_tokens": 4096}
    # The console holds the exchange, so the provider keeps nothing.
    assert body["store"] is False
    assert json.loads(reply.text) == ANSWER
    assert reply.usage == {"input_tokens": 3, "output_tokens": 5}


def test_a_retry_carries_the_whole_exchange(monkeypatch: pytest.MonkeyPatch) -> None:
    """An interaction's own history is kept by its id, and nothing here holds
    one, so the turns go together in one labelled input."""
    fake = with_gemini(monkeypatch, FakeInteraction("{}"))
    llm.ask(
        model("gemini"),
        "k",
        "s",
        [
            {"role": "user", "content": "write it"},
            {"role": "assistant", "content": "SELECT 1"},
            {"role": "user", "content": "that column does not exist"},
        ],
        SCHEMA,
    )
    assert fake.interactions.body["input"].split("\n\n") == [
        "USER: write it",
        "ASSISTANT: SELECT 1",
        "USER: that column does not exist",
    ]


class FakeItem:
    def __init__(self, text: str) -> None:
        self.text = text


class FakeStep:
    def __init__(self, kind: str, *texts: str) -> None:
        self.type = kind
        self.content = [FakeItem(t) for t in texts]


class FakeSteps:
    """An interaction the SDK's own helper found no text in: it leaves
    output_text unset rather than empty, so the steps are all there is."""

    def __init__(self, *steps: FakeStep) -> None:
        self.steps = list(steps)
        self.output_text, self.status, self.model, self.usage = None, "completed", "m", None


def test_an_answer_the_sdk_found_no_text_in_is_read_from_the_steps(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`output_text` is the SDK joining the trailing text blocks, and it sets
    nothing when it finds none - which an answer of "" would look like too."""
    answer = FakeSteps(
        FakeStep("user_input", "write it"),
        FakeStep("thought", "thinking"),
        FakeStep("model_output", json.dumps(ANSWER)),
    )
    with_gemini(monkeypatch, answer)
    reply = llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert json.loads(reply.text) == ANSWER
    # Nothing was sent about tokens, so nothing is claimed about them.
    assert reply.usage == {"input_tokens": 0, "output_tokens": 0}


def test_a_reply_says_who_answered(monkeypatch: pytest.MonkeyPatch) -> None:
    """`assistant` names the provider in what it tells a person, so a Gemini
    answer is never reported as Claude's."""
    with_gemini(monkeypatch, FakeInteraction("{}"))
    assert llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA).provider == "gemini"
    sent = Sent({"choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}]})
    with_transport(monkeypatch, sent)
    assert llm.ask(model("openai"), "k", "s", MESSAGES, SCHEMA).provider == "openai"


def test_a_provider_is_named_the_way_a_person_reads_it() -> None:
    assert llm.provider_name("gemini") == "Gemini"
    assert llm.provider_name("") == "The provider"


def test_a_gemini_gateway_reaches_the_client(monkeypatch: pytest.MonkeyPatch) -> None:
    """A model with an endpoint of its own still goes through it, headers and
    all, which is what the SDK takes http_options for."""
    fake = with_gemini(monkeypatch, FakeInteraction("{}"))
    llm.ask(
        model("gemini", base_url="https://gw.example/v1", headers={"x-tenant": "acme"}),
        "k",
        "s",
        MESSAGES,
        SCHEMA,
    )
    assert fake.base == "https://gw.example/v1"
    assert fake.headers == {"x-tenant": "acme"}


def test_a_cut_off_gemini_answer_is_named_the_way_assistant_checks_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with_gemini(monkeypatch, FakeInteraction("{}", status="incomplete"))
    reply = llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert reply.stop_reason == "max_tokens"


@pytest.mark.parametrize(
    ("code", "status", "says"),
    [
        (401, 503, "rejected the API key"),
        (404, 503, "doesn't recognise the active model"),
        (429, 429, "is busy right now"),
        (400, 502, "couldn't answer that request"),
    ],
)
def test_what_gemini_said_no_with_is_what_the_console_answers(
    monkeypatch: pytest.MonkeyPatch, code: int, status: int, says: str
) -> None:
    """The SDK carries the HTTP status on the error as `code`; the console's
    own statuses and wording are the ones every provider already gets."""
    with_gemini(monkeypatch, genai_errors.APIError(code, {"error": {"message": "no"}}))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == status
    assert says in refused.value.message


def test_a_gemini_call_that_never_landed_is_a_server_to_reach(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No status means no answer, which is not the same as being refused."""
    with_gemini(monkeypatch, genai_errors.APIError(0, {}))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == 503
    assert "Couldn't reach Gemini" in refused.value.message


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


# ------------------------------------------ what the Interactions API raises
def _google_answered(status: int, body: object) -> Exception:
    request = genai_httpx.Request("POST", "https://generativelanguage.googleapis.com/x")
    response = genai_httpx.Response(status, request=request)
    return GeminiApiError.generate(status, body, None, response)


def test_a_gemini_key_google_turns_down_is_named_as_the_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The Interactions API raises errors of its own, not the SDK's APIError.
    Uncaught, a wrong key was a 500 on Try; and Google says 400 for a wrong
    key, so it is read from the reason rather than the status."""
    body = [
        {
            "error": {
                "code": 400,
                "status": "INVALID_ARGUMENT",
                "details": [{"reason": "API_KEY_INVALID"}],
            }
        }
    ]
    with_gemini(monkeypatch, _google_answered(400, body))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == 503
    assert "rejected the API key" in refused.value.message


@pytest.mark.parametrize(
    ("code", "says"), [(400, "couldn't answer"), (429, "is busy"), (404, "doesn't recognise")]
)
def test_what_the_interactions_api_said_no_with_is_answered(
    monkeypatch: pytest.MonkeyPatch, code: int, says: str
) -> None:
    with_gemini(monkeypatch, _google_answered(code, {"error": {"message": "no"}}))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert says in refused.value.message


def test_an_interactions_call_that_never_landed_is_a_server_to_reach(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    request = genai_httpx.Request("POST", "https://generativelanguage.googleapis.com/x")
    with_gemini(monkeypatch, GeminiConnectionError(request=request))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == 503
    assert "Couldn't reach Gemini" in refused.value.message


@pytest.mark.parametrize("provider", ["anthropic", "gemini", "openai"])
def test_an_sdk_failing_some_other_way_is_a_failed_call_not_a_500(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    """Whatever an SDK raises that its branch does not know is still the
    provider failing, and says so - naming the kind, never the message, which
    can carry the request."""

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("sk-secret-in-the-message")

    monkeypatch.setattr(
        llm,
        {"anthropic": "_ask_anthropic", "gemini": "_ask_gemini", "openai": "_ask_http"}[provider],
        broken,
    )
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model(provider), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == 502
    assert "RuntimeError" in refused.value.message
    assert "sk-secret" not in refused.value.message


@pytest.mark.parametrize("provider", ["gemini", "openai"])
def test_a_base_url_gone_bad_since_it_was_saved_is_a_400(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    """The check before each call sat outside the handler meant for it."""
    with_gemini(monkeypatch, {})
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model(provider, base_url="ftp://nowhere"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.status_code == 400


def test_a_request_google_refuses_carries_googles_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ "Couldn't answer that request" gave nobody anything to fix; Google's
    message names the model id or the setting it would not take. The key is
    struck out of it, should it ever appear."""
    body = {"error": {"code": 400, "message": "Model  gemini-x\nis not found for key k-123."}}
    with_gemini(monkeypatch, _google_answered(400, body))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k-123", "s", MESSAGES, SCHEMA)
    assert refused.value.message == (
        "Gemini couldn't answer that request. Google said: "
        "Model gemini-x is not found for key [key]."
    )


def test_a_refusal_with_no_reason_reads_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    with_gemini(monkeypatch, _google_answered(400, None))
    with pytest.raises(llm.LlmError) as refused:
        llm.ask(model("gemini"), "k", "s", MESSAGES, SCHEMA)
    assert refused.value.message == "Gemini couldn't answer that request."
