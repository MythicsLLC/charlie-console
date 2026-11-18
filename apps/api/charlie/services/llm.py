"""Asking a model for JSON, whichever provider it belongs to.

`services/assistant` owns the prompt and the loop that checks what comes
back. This owns the one thing providers differ by: how a request is shaped,
where the answer sits in the reply, and what an error means.

Anthropic keeps its SDK. Its adaptive thinking, effort levels and fallback
betas are settings this console already sends, and rewriting that path in
raw HTTP for the sake of uniformity would quietly drop them. The others go
over `httpx2`, which the Oracle client already brings in, because one
request builder and one reply reader is all they need.

Nothing here logs a request or an error body. A provider echoes the request
back in its errors often enough, and the request carries the key.
"""

import ipaddress
import json
import logging
import socket
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import anthropic
import httpx as genai_httpx  # what google-genai posts with; `httpx` below is httpx2
import httpx2 as httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types

# The Interactions API is a generated client inside google-genai, and it
# raises its own errors - not `genai_errors.APIError` and not httpx's. Caught
# as the others are, a bad key or an unreachable Google came out as a 500.
# Should the SDK move this, `ask`'s own net still turns it into a failed call.
from google.genai._gaos.lib.compat_errors import GeminiNextGenAPIClientError as GeminiApiError

from charlie.models import AiModel

TIMEOUT = 120.0
ANTHROPIC, OPENAI, GEMINI = "anthropic", "openai", "gemini"
PROVIDERS = (ANTHROPIC, OPENAI, GEMINI)
DEFAULT_BASE = {
    ANTHROPIC: "https://api.anthropic.com",
    OPENAI: "https://api.openai.com/v1",
    GEMINI: "https://generativelanguage.googleapis.com/v1beta",
}
# Anthropic only, as today: a model that takes neither adaptive thinking nor
# an effort level, and the models a server-side fallback is asked for.
NO_EFFORT = ("claude-haiku",)
FALLBACK_MODELS = ("claude-opus-5", "claude-fable-5")
FALLBACK_BETA = "server-side-fallback-2026-07-01"

log = logging.getLogger(__name__)


class LlmError(Exception):
    """A provider said no. `status_code` is what the console answers with,
    the same shape `assistant.AssistantError` carries so a caller can treat
    the two alike."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code, self.message = status_code, message


@dataclass
class Reply:
    """What a model answered, the same few facts whoever it was."""

    model: str
    text: str
    stop_reason: str = ""
    usage: dict[str, int] = field(default_factory=dict)
    # Who answered, so a failure further up can name them. Empty only on a
    # Reply built by something that predates this.
    provider: str = ""


def supports_effort(model_id: str) -> bool:
    return not model_id.startswith(NO_EFFORT)


# Where a cloud instance keeps its own credentials. No model is served from
# any of these, so refusing them costs nothing and stops a model being
# pointed at the instance's role credentials to have them read back as an
# answer. Link-local covers 169.254.169.254 and its IPv4-mapped form; these
# are the ones outside it.
METADATA_NAMES = frozenset({"metadata.google.internal", "metadata", "metadata.goog"})
METADATA_ADDRESSES = frozenset(
    {
        ipaddress.ip_address("100.100.100.200"),  # Alibaba
        ipaddress.ip_address("fd00:ec2::254"),  # AWS over IPv6
    }
)
# Headers that only ever mean "I am talking to an instance's metadata
# service". A pasted curl should never carry one, and letting an
# administrator add one by hand serves nothing.
METADATA_HEADERS = frozenset(
    {
        "metadata-flavor",
        "metadata",
        "x-aws-ec2-metadata-token",
        "x-aws-ec2-metadata-token-ttl-seconds",
    }
)


def _plain(address: Any) -> Any:
    """An IPv4-mapped IPv6 address as the IPv4 one it carries, so a blocklist
    does not have to be written twice."""
    mapped = getattr(address, "ipv4_mapped", None)
    return mapped if mapped is not None else address


def _is_metadata(address: Any) -> bool:
    plain = _plain(address)
    return bool(plain.is_link_local) or plain in METADATA_ADDRESSES


def _resolves_to_metadata(host: str, port: int | None) -> bool:
    """Whether a name points at a metadata service.

    A name that does not resolve is allowed: a self-hosted endpoint often
    cannot be looked up from here, and failing to resolve is not evidence of
    anything. This is checked again before each request, because a name can
    be repointed after it was saved.
    """
    try:
        found = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except (socket.gaierror, UnicodeError, ValueError):
        return False
    for info in found:
        try:
            address = ipaddress.ip_address(info[4][0])
        except ValueError:
            continue
        if _is_metadata(address):
            return True
    return False


def check_base_url(value: str) -> str:
    """A base URL an administrator may save, or a reason it is refused.

    A private or loopback address is allowed on purpose: a self-hosted model
    or a gateway on the same network is the point of the field, and refusing
    those would leave only the three public providers. What is refused is
    every way of naming a cloud's metadata service.
    """
    text = value.strip()
    if not text:
        return ""
    parts = urlsplit(text)
    if parts.scheme not in ("http", "https"):
        raise ValueError("The base URL must start with http:// or https://.")
    # A trailing dot is the same name to a resolver, and `metadata.google
    # .internal.` would otherwise walk past a list of names.
    host = (parts.hostname or "").strip().rstrip(".").lower()
    if not host:
        raise ValueError("The base URL has no host.")
    if host in METADATA_NAMES:
        raise ValueError("That address serves instance credentials, not models.")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if _resolves_to_metadata(host, parts.port):
            raise ValueError("That address serves instance credentials, not models.") from None
        return text.rstrip("/")
    if _is_metadata(address):
        raise ValueError("That address serves instance credentials, not models.")
    return text.rstrip("/")


def check_headers(headers: dict[str, str]) -> dict[str, str]:
    """The extra headers a model may carry, or a reason they are refused."""
    for name in headers:
        if name.strip().lower() in METADATA_HEADERS:
            raise ValueError(f"{name} is a metadata service header, not a model's.")
    return headers


def base_url(model: AiModel) -> str:
    """Where this model's requests go. Empty means the provider's own, so a
    gateway or a self-hosted endpoint needs no code change."""
    return (model.base_url or DEFAULT_BASE.get(model.provider, "")).rstrip("/")


# ------------------------------------------------------------- what came back
def _text_of(payload: dict[str, Any], provider: str) -> str:
    """Where the answer is kept. OpenAI-shaped: the two providers with an SDK
    read their own answers."""
    choices = payload.get("choices") or [{}]
    return str((choices[0].get("message") or {}).get("content") or "")


def unwrap(text: str) -> str:
    """The JSON out of an answer that came fenced.

    A model asked for JSON mostly returns JSON. One that wraps it in a code
    fence anyway has still answered, and refusing that would be strictness
    nobody is served by.
    """
    stripped = text.strip()
    if not stripped.startswith("```"):
        return stripped
    body = stripped.split("\n", 1)[1] if "\n" in stripped else ""
    return body.rsplit("```", 1)[0].strip()


def _usage_of(payload: dict[str, Any], provider: str) -> dict[str, int]:
    usage = payload.get("usage") or {}
    return {
        "input_tokens": int(usage.get("prompt_tokens") or 0),
        "output_tokens": int(usage.get("completion_tokens") or 0),
    }


# ------------------------------------------------------------------- errors
def provider_name(provider: str) -> str:
    """A provider as a person reads it. `assistant` names them the same way,
    so one failure does not blame Anthropic for Google's answer."""
    return provider.title() or "The provider"


def describe(status: int, provider: str) -> tuple[int, str]:
    """A provider's status as (what the console answers, what a person reads).

    The statuses and the phrasing are the ones `assistant.describe_error`
    established, because they are what the console and its tests already mean
    by each kind of failure; only the provider's name is new, since "Claude"
    is wrong for a Gemini model.
    """
    who = provider_name(provider)
    if status in (401, 403):
        return 503, f"{who} rejected the API key for this model."
    if status == 429:
        return 429, f"{who} is busy right now. Try again in a minute."
    if status == 404:
        return 503, (
            f"{who} doesn't recognise the active model. Pick another on the AI assistant page."
        )
    if status >= 500:
        return 502, f"{who} had a problem answering. Try again shortly."
    return 502, f"{who} couldn't answer that request."


def from_anthropic(err: anthropic.APIError) -> LlmError:
    """The SDK's exceptions in the same shape as everyone else's."""
    if isinstance(err, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return LlmError(*describe(401, ANTHROPIC))
    if isinstance(err, anthropic.RateLimitError):
        return LlmError(*describe(429, ANTHROPIC))
    if isinstance(err, anthropic.NotFoundError):
        return LlmError(*describe(404, ANTHROPIC))
    if isinstance(err, anthropic.APITimeoutError | anthropic.APIConnectionError):
        return LlmError(503, "Couldn't reach Anthropic. Try again shortly.")
    if isinstance(err, anthropic.APIStatusError):
        return LlmError(*describe(err.status_code, ANTHROPIC))
    return LlmError(*describe(0, ANTHROPIC))


# ------------------------------------------------------------- the requests
def anthropic_kwargs(
    model: AiModel, system: str, messages: list[Any], schema: dict[str, Any]
) -> dict[str, Any]:
    """The call as this console has always made it."""
    output_config: dict[str, Any] = {"format": {"type": "json_schema", "schema": schema}}
    kwargs: dict[str, Any] = {
        "model": model.model_id,
        "max_tokens": model.max_tokens,
        "system": system,
        "messages": messages,
        "output_config": output_config,
    }
    if supports_effort(model.model_id):
        kwargs["thinking"] = {"type": "adaptive"}
        output_config["effort"] = model.effort
    if model.model_id.startswith(FALLBACK_MODELS):
        kwargs["betas"] = [FALLBACK_BETA]
        kwargs["fallbacks"] = "default"
    return kwargs


def openai_body(
    model: AiModel, system: str, messages: list[Any], schema: dict[str, Any]
) -> dict[str, Any]:
    return {
        "model": model.model_id,
        "max_completion_tokens": model.max_tokens,
        "messages": [{"role": "system", "content": system}, *messages],
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "rule", "schema": schema, "strict": False},
        },
    }


# ------------------------------------------------------------------- Gemini
# Google is asked through its own SDK and its Interactions API, not by hand:
# `generateContent` with a responseSchema is the older shape, and the schema
# the assistant asks for was refused by it (a 400, which the console could
# only report as "Gemini couldn't answer that request"). The SDK also keeps
# up with a shape that is still beta.
def gemini_client(key: str, base: str, headers: dict[str, str]) -> Any:
    """The SDK client for one Gemini model.

    A seam, the way `anthropic_client` is one: the tests put a stand-in here
    rather than reaching Google. `base` is passed on when the model carries
    one, so a gateway or a proxy still works; empty leaves the SDK its own
    endpoint.
    """
    options: genai_types.HttpOptionsDict = {}
    if base:
        options["base_url"] = base
    if headers:
        options["headers"] = headers
    if options:
        return genai.Client(api_key=key, http_options=options)
    return genai.Client(api_key=key)


def gemini_input(messages: list[Any]) -> str:
    """The exchange as one input.

    The Interactions API keeps a conversation on its own side, named by the
    id of the interaction before it. Nothing here holds that id - a retry
    arrives as the whole exchange again - so the turns are labelled and sent
    together, which is also what lets every ask be `store=False`.
    """
    if len(messages) == 1:
        return str(messages[0].get("content", ""))
    return "\n\n".join(
        f"{'ASSISTANT' if m.get('role') == 'assistant' else 'USER'}: {m.get('content', '')}"
        for m in messages
    )


def gemini_request(
    model: AiModel, system: str, messages: list[Any], schema: dict[str, Any]
) -> dict[str, Any]:
    """One ask, as `client.interactions.create` takes it.

    `response_format` is where the Interactions API keeps what
    generateContent called responseMimeType and responseSchema.
    """
    return {
        "model": model.model_id,
        "system_instruction": system,
        "input": gemini_input(messages),
        "response_format": {"type": "text", "mime_type": "application/json", "schema": schema},
        "generation_config": {"max_output_tokens": model.max_tokens},
        # The console holds the exchange itself, so nothing of a customer's
        # data needs to stay with the provider between asks.
        "store": False,
    }


# What an interaction's status says about why it stopped, under the names
# `assistant._answer` looks for. A finished one says nothing: it answered.
GEMINI_STOP = {"incomplete": "max_tokens", "failed": "refusal"}


def _endpoint(model: AiModel, key: str) -> tuple[str, dict[str, str]]:
    """Where to post, and what to sign it with. OpenAI-shaped: Anthropic and
    Gemini each go through their own SDK."""
    base = base_url(model)
    headers = {str(k): str(v) for k, v in (model.headers or {}).items()}
    headers["content-type"] = "application/json"
    headers["authorization"] = f"Bearer {key}"
    return f"{base}/chat/completions", headers


# ----------------------------------------------------------------- asking
def ask(
    model: AiModel,
    key: str,
    system: str,
    messages: list[Any],
    schema: dict[str, Any],
) -> Reply:
    """One answer from this model, as JSON text.

    `key` is the model's own, revealed by the caller; nothing here reads a
    secret or an environment variable.
    """
    if not key:
        raise LlmError(400, f"{model.name} has no API key. Set one on the model.")
    if model.provider not in PROVIDERS:
        raise LlmError(400, f"{model.name} has an unknown provider, {model.provider!r}.")
    asking = {ANTHROPIC: _ask_anthropic, GEMINI: _ask_gemini}.get(model.provider, _ask_http)
    try:
        return asking(model, key, system, messages, schema)
    except LlmError:
        raise
    except Exception as err:
        # An SDK raising something its provider's branch above does not know
        # is still a failed call, not a broken console: the person trying the
        # model reads that it failed instead of a bare 500. Only the type is
        # logged - an SDK's message can carry the request, and with it the key.
        log.warning("%s model %s failed with %s", model.provider, model.id, type(err).__name__)
        who = provider_name(model.provider)
        raise LlmError(502, f"{who} couldn't answer that request ({type(err).__name__}).") from err


def anthropic_client(key: str, base: str) -> Any:
    """The SDK client for one model. A seam: the tests replace this with a
    stand-in, the way they replaced the client dependency before a model
    carried its own key."""
    return anthropic.Anthropic(api_key=key, base_url=base or None)


def _ask_anthropic(
    model: AiModel, key: str, system: str, messages: list[Any], schema: dict[str, Any]
) -> Reply:
    client = anthropic_client(key, model.base_url)
    try:
        response = client.beta.messages.create(**anthropic_kwargs(model, system, messages, schema))
    except anthropic.APIError as err:
        raise from_anthropic(err) from err
    text = next((b.text for b in response.content if b.type == "text"), "")
    return Reply(
        model=response.model,
        text=text,
        stop_reason=str(response.stop_reason or ""),
        provider=ANTHROPIC,
        usage={
            "input_tokens": response.usage.input_tokens,
            "output_tokens": response.usage.output_tokens,
        },
    )


def gemini_text(answer: Any) -> str:
    """The text of an interaction.

    `output_text` is the SDK's own joining of the trailing text blocks, and it
    leaves the field unset when it finds none - which cannot be told apart
    from an answer of "". So the steps are read directly when it is missing,
    and an answer that arrived in a shape the helper walked past is still
    found rather than reported as a model that said nothing.
    """
    text = str(getattr(answer, "output_text", "") or "")
    if text:
        return text
    parts: list[str] = []
    for step in getattr(answer, "steps", None) or []:
        if str(getattr(step, "type", "")) != "model_output":
            continue
        for item in getattr(step, "content", None) or []:
            part = getattr(item, "text", None)
            if isinstance(part, str) and part:
                parts.append(part)
    return "".join(parts)


def google_said(err: Exception, key: str = "") -> str:
    """Google's own one-line reason for a refused request, or "".

    A 400 is the one refusal a person can act on - a model id Google does not
    know, a setting that model will not take - and "couldn't answer that
    request" gives them nothing to act with. Google's message names the field;
    it does not echo the request. The key is struck out all the same, and the
    message cut short, since it is shown on the page.
    """
    body = getattr(err, "body", None)
    if isinstance(body, list) and body:
        body = body[0]
    said = ""
    if isinstance(body, dict):
        inner = body.get("error", body)
        if isinstance(inner, dict):
            said = str(inner.get("message") or "")
    said = " ".join(said.split())
    if key:
        said = said.replace(key, "[key]")
    return said[:300] + ("…" if len(said) > 300 else "")


def from_genai(err: Exception, key: str = "") -> LlmError:
    """A google-genai failure as one of ours.

    `code` is the HTTP status the SDK read off the response; a call that never
    got an answer carries none, which is a server to reach rather than one
    that said no.
    """
    # `code` on the SDK's own errors, `status_code` on the Interactions API's.
    for name in ("code", "status_code"):
        code = getattr(err, name, None)
        if isinstance(code, int) and code:
            # Google answers a wrong key with a 400, not a 401, so it read as
            # a request Gemini could not answer. Its reason says otherwise.
            if code == 400 and "API_KEY_INVALID" in f"{getattr(err, 'body', '')} {err}":
                code = 401
            status, message = describe(code, GEMINI)
            said = google_said(err, key) if code == 400 else ""
            return LlmError(status, f"{message} Google said: {said}" if said else message)
    return LlmError(503, "Couldn't reach Gemini. Try again shortly.")


def _ask_gemini(
    model: AiModel, key: str, system: str, messages: list[Any], schema: dict[str, Any]
) -> Reply:
    try:
        check_base_url(base_url(model))  # a name can be repointed after it was saved
        client = gemini_client(key, model.base_url, model.headers or {})
        answer = client.interactions.create(
            **gemini_request(model, system, messages, schema), timeout=TIMEOUT
        )
    except ValueError as err:  # check_base_url, on a name repointed since
        raise LlmError(400, str(err)) from err
    except (genai_errors.APIError, GeminiApiError) as err:
        raise from_genai(err, key) from err
    except genai_httpx.HTTPError as err:
        raise LlmError(503, "Couldn't reach Gemini. Try again shortly.") from err
    # Read off the interaction defensively: the Interactions API is beta, and
    # a field it stops sending must not become a 500 here.
    usage = getattr(answer, "usage", None)
    return Reply(
        model=str(getattr(answer, "model", "") or model.model_id),
        text=unwrap(gemini_text(answer)),
        stop_reason=GEMINI_STOP.get(str(getattr(answer, "status", "") or ""), ""),
        provider=GEMINI,
        usage={
            "input_tokens": int(getattr(usage, "total_input_tokens", 0) or 0),
            "output_tokens": int(getattr(usage, "total_output_tokens", 0) or 0),
        },
    )


def _ask_http(
    model: AiModel, key: str, system: str, messages: list[Any], schema: dict[str, Any]
) -> Reply:
    url, headers = _endpoint(model, key)
    body = openai_body(model, system, messages, schema)
    try:
        check_base_url(base_url(model))  # a name can be repointed after it was saved
        # No redirects: a 302 to a metadata address would walk past every
        # check above.
        with httpx.Client(timeout=TIMEOUT, follow_redirects=False) as client:
            response = client.post(url, headers=headers, json=body)
    except ValueError as err:  # check_base_url, on a name repointed since
        raise LlmError(400, str(err)) from err
    except httpx.TimeoutException as err:
        raise LlmError(503, f"Couldn't reach {model.provider.title()}. Try again shortly.") from err
    except httpx.HTTPError as err:
        raise LlmError(503, f"Couldn't reach {model.provider.title()}. Try again shortly.") from err

    if response.status_code >= 400:
        raise LlmError(*describe(response.status_code, model.provider))
    try:
        payload = response.json()
    except (json.JSONDecodeError, ValueError) as err:
        raise LlmError(502, f"{model.provider.title()} did not answer with JSON.") from err
    if not isinstance(payload, dict):
        raise LlmError(502, f"{model.provider.title()} did not answer with JSON.")

    text = unwrap(_text_of(payload, model.provider))
    return Reply(
        model=str(payload.get("model") or model.model_id),
        text=text,
        stop_reason=_stop_of(payload, model.provider),
        provider=model.provider,
        usage=_usage_of(payload, model.provider),
    )


def _stop_of(payload: dict[str, Any], provider: str) -> str:
    """Normalised to the words `assistant` already checks for."""
    choices = payload.get("choices") or [{}]
    reason = str(choices[0].get("finish_reason") or "")
    return {"length": "max_tokens", "content_filter": "refusal"}.get(reason, reason)
