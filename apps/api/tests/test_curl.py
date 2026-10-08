"""Reading a pasted curl into a model's setup.

The commands here are the shape each provider's own documentation prints,
including the line continuations, because that is what gets pasted.
"""

import pytest

from charlie.services import curl

ANTHROPIC = """curl https://api.anthropic.com/v1/messages \\
  -H "x-api-key: sk-ant-secret" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "content-type: application/json" \\
  -d '{"model": "claude-opus-5", "max_tokens": 1024, "messages": []}'"""

OPENAI = """curl https://api.openai.com/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer sk-openai-secret" \\
  -d '{"model": "gpt-5", "max_tokens": 2048, "messages": []}'"""

GEMINI_URL = (
    "https://generativelanguage.googleapis.com"
    "/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-secret"
)
GEMINI = (
    'curl "' + GEMINI_URL + '" \\\n'
    "  -H 'Content-Type: application/json' \\\n"
    "  -X POST \\\n"
    "  -d '{\"contents\": []}'"
)


def test_an_anthropic_curl_fills_the_form() -> None:
    out = curl.parse(ANTHROPIC)
    assert out.provider == "anthropic"
    assert out.url == "https://api.anthropic.com/v1/messages"
    assert out.model_id == "claude-opus-5"
    assert out.max_tokens == 1024
    assert out.api_key == "sk-ant-secret"
    # The version header is the request's; content-type is not worth keeping.
    assert out.headers == {"anthropic-version": "2023-06-01"}


def test_an_openai_curl_takes_the_key_out_of_the_bearer() -> None:
    out = curl.parse(OPENAI)
    assert out.provider == "openai"
    assert out.model_id == "gpt-5"
    assert out.max_tokens == 2048
    assert out.api_key == "sk-openai-secret", "the scheme is not part of the key"
    assert out.headers == {}


def test_a_gemini_curl_takes_the_key_out_of_the_query_and_the_model_out_of_the_path() -> None:
    """Gemini signs in through the URL and names the model in the path, so a
    stored URL would otherwise carry the key."""
    out = curl.parse(GEMINI)
    assert out.provider == "gemini"
    assert out.api_key == "AIza-secret"
    assert "key=" not in out.url
    assert out.model_id == "gemini-2.5-flash"


def test_a_gateway_is_read_by_how_it_signs_in() -> None:
    """A host nobody recognises still has an auth header that says enough."""
    out = curl.parse(
        'curl https://llm.internal.example/v1/messages -H "x-api-key: k" -d \'{"model": "m"}\''
    )
    assert out.provider == "anthropic"
    assert out.url == "https://llm.internal.example/v1/messages"
    assert out.model_id == "m"


def test_a_bearer_on_an_unknown_host_reads_as_openai() -> None:
    out = curl.parse(
        "curl https://gw.example/v1/chat/completions "
        '-H "Authorization: Bearer k" -d \'{"model": "m"}\''
    )
    assert out.provider == "openai"


@pytest.mark.parametrize(
    ("command", "says"),
    [
        ("", "Paste a curl"),
        ("wget https://example.com", "does not start with `curl`"),
        ("curl -H 'x-api-key: k'", "no URL"),
        ("curl 'https://example.com -H broken", "could not be read"),
    ],
)
def test_a_command_it_cannot_read_says_so(command: str, says: str) -> None:
    """Rather than half-filling a form, which is the half nobody checks."""
    with pytest.raises(curl.CurlError) as caught:
        curl.parse(command)
    assert says in str(caught.value)


def test_it_reports_what_it_filled_in() -> None:
    assert set(curl.parse(ANTHROPIC).found) == {"url", "provider", "model", "max tokens", "API key"}


def test_a_curl_with_no_body_still_gives_the_endpoint() -> None:
    out = curl.parse("curl https://api.openai.com/v1/chat/completions -H 'Authorization: Bearer k'")
    assert out.url == "https://api.openai.com/v1/chat/completions"
    assert out.model_id == ""
    assert out.max_tokens == 0
    assert out.found == ["url", "provider", "API key"]


def test_gemini_names_its_token_limit_its_own_way() -> None:
    out = curl.parse(
        "curl https://generativelanguage.googleapis.com/v1beta/models/g:generateContent "
        '-H "x-goog-api-key: k" -d \'{"maxOutputTokens": 512}\''
    )
    assert out.max_tokens == 512
    assert out.api_key == "k"
