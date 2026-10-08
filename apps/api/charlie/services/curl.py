"""Reading a pasted curl into a model's setup.

Every provider's documentation opens with a curl. Rather than ask an
administrator to take it apart into a form - the endpoint here, the key
there, the model id out of the JSON - this reads it.

What it cannot find it leaves alone, and a command it cannot read at all is
refused with the reason. A parser that half-fills a form quietly is worse
than one that says it did not understand: the half it got wrong is the half
nobody checks.
"""

import json
import shlex
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

# Headers that carry the key rather than anything about the request.
AUTH_HEADERS = ("authorization", "x-api-key", "x-goog-api-key", "api-key")
# Hosts a provider is recognised by, longest first so a gateway that names
# two of them lands on the one it actually speaks.
HOSTS: tuple[tuple[str, str], ...] = (
    ("generativelanguage.googleapis.com", "gemini"),
    ("api.anthropic.com", "anthropic"),
    ("api.openai.com", "openai"),
)
PROVIDERS = ("anthropic", "openai", "gemini")


class CurlError(ValueError):
    """The command cannot be read as a curl."""


@dataclass
class Parsed:
    """A curl, as the model form needs it."""

    url: str = ""
    provider: str = ""
    model_id: str = ""
    max_tokens: int = 0
    api_key: str = ""
    headers: dict[str, str] = field(default_factory=dict)

    @property
    def found(self) -> list[str]:
        """What it filled in, so the console can say so."""
        names = {
            "url": self.url,
            "provider": self.provider,
            "model": self.model_id,
            "max tokens": self.max_tokens,
            "API key": self.api_key,
        }
        return [name for name, value in names.items() if value]


def _tokens(command: str) -> list[str]:
    text = command.strip()
    if not text:
        raise CurlError("Paste a curl command.")
    # Shell line continuations, as every documentation page wraps them.
    text = text.replace("\\\n", " ").replace("^\n", " ").replace("`\n", " ")
    try:
        parts = shlex.split(text)
    except ValueError as err:  # an unbalanced quote
        raise CurlError(f"That command could not be read: {err}.") from err
    if not parts or parts[0] != "curl":
        raise CurlError("That does not start with `curl`.")
    return parts[1:]


def _split_header(value: str) -> tuple[str, str]:
    name, _, rest = value.partition(":")
    return name.strip(), rest.strip()


def _key_from(name: str, value: str) -> str:
    """The key out of an auth header, whichever way it carries it."""
    if name.lower() == "authorization":
        prefix, _, rest = value.partition(" ")
        return rest.strip() if prefix.lower() in {"bearer", "token"} else value
    return value


def _strip_query_key(url: str) -> tuple[str, str]:
    """Gemini puts the key in the query string; it does not belong in a URL
    that gets stored and shown."""
    parts = urlsplit(url)
    if not parts.query:
        return url, ""
    kept = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "key"]
    found = [v for k, v in parse_qsl(parts.query, keep_blank_values=True) if k == "key"]
    cleaned = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(kept), parts.fragment))
    return cleaned, found[0] if found else ""


def provider_of(url: str, auth_header: str = "") -> str:
    """Which provider a request is for, by where it goes and how it signs in.

    The host first, because it is the thing that cannot be wrong. Failing
    that - a gateway, a self-hosted endpoint - the header the key arrived in:
    only Anthropic uses `x-api-key`, only Google uses `x-goog-api-key`, and a
    bearer token is OpenAI's convention and most gateways'.
    """
    host = urlsplit(url).netloc.lower()
    for known, provider in HOSTS:
        if host.endswith(known):
            return provider
    name = auth_header.lower()
    if name == "x-goog-api-key":
        return "gemini"
    if name == "x-api-key":
        return "anthropic"
    return "openai" if host else ""


def _body(parts: list[str], at: int) -> dict[str, Any]:
    try:
        loaded = json.loads(parts[at])
    except (IndexError, json.JSONDecodeError):
        return {}
    return loaded if isinstance(loaded, dict) else {}


def parse(command: str) -> Parsed:
    """A pasted curl as the model form needs it."""
    parts = _tokens(command)
    out = Parsed()
    body: dict[str, Any] = {}
    auth_header = ""
    index = 0
    while index < len(parts):
        token = parts[index]
        if token in {"-H", "--header"} and index + 1 < len(parts):
            name, value = _split_header(parts[index + 1])
            if name:
                if name.lower() in AUTH_HEADERS:
                    if not out.api_key:
                        out.api_key, auth_header = _key_from(name, value), name
                elif name.lower() not in {"content-type", "accept", "content-length"}:
                    out.headers[name] = value
            index += 2
            continue
        if token in {"-d", "--data", "--data-raw", "--data-binary"}:
            body = body or _body(parts, index + 1)
            index += 2
            continue
        if token in {"-X", "--request", "-u", "--user"}:
            index += 2  # the method is the provider's business, not the form's
            continue
        if token.startswith("-"):
            index += 1
            continue
        if not out.url and "://" in token:
            out.url = token
        index += 1

    if not out.url:
        raise CurlError("That command has no URL.")
    out.url, query_key = _strip_query_key(out.url)
    out.api_key = out.api_key or query_key
    out.provider = provider_of(out.url, auth_header)

    model = body.get("model")
    if isinstance(model, str):
        out.model_id = model
    for name in ("max_tokens", "max_output_tokens", "maxOutputTokens"):
        limit = body.get(name)
        if isinstance(limit, int) and limit > 0:
            out.max_tokens = limit
            break
    # Gemini names the model in the path, not the body:
    # /v1beta/models/gemini-2.5-flash:generateContent
    if not out.model_id and out.provider == "gemini":
        tail = urlsplit(out.url).path.rsplit("/", 1)[-1]
        out.model_id = tail.split(":", 1)[0]
    return out
