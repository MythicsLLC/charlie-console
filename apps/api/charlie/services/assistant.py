"""English to PostgreSQL for validation rules, with Claude (plan §5.4).

The component's real schema goes to the model as DDL, the answer comes back
as structured JSON ({sql, explanation}), and the SQL is verified against that
same schema. If verification fails (an unknown table, anything that writes),
the errors go back to the model once for a repair pass. What the model writes
is only ever a draft: it is saved as a draft rule, tested in the sandbox and
approved by an administrator before it can run against anyone's data.
"""

import json
from dataclasses import dataclass, field
from typing import Any

import anthropic
from anthropic.types.beta import BetaMessage

from charlie.models import AiModel
from charlie.services import rule_schema
from charlie.services.rule_schema import RuleSchema, Verification

MAX_ATTEMPTS = 2  # the first answer, and one repair pass

# Models with server-side refusal fallbacks: a declined request is re-run on
# Anthropic's recommended fallback model inside the same call.
FALLBACK_MODELS = ("claude-opus-5", "claude-fable-5")
FALLBACK_BETA = "server-side-fallback-2026-07-01"

SYSTEM_PROMPT = """You write PostgreSQL validation queries for Oracle HCM Data Loader (HDL) data.

A validation rule is a single read-only SELECT. Every row it returns is shown to \
the person loading the data as a finding: one record that breaks the rule. A rule \
that returns no rows means the data passed.

How to write one:
- Use only the tables and columns in the schema below; never invent a name.
- Select line_number from the staging table first, so each finding points at a \
line of the HDL file, then the columns that explain the finding.
- PostgreSQL dialect: `~` and `!~` for regular expressions, btrim() for \
whitespace, CURRENT_DATE for today, `||` to concatenate.
- A required-value check treats blanks as missing: `col IS NULL OR btrim(col) = ''`.
- To check a value exists in reference data, LEFT JOIN the reference table and \
test the joined side for NULL.
- One statement, no trailing semicolon, nothing that writes.
- Uppercase keywords, one clause per line.

In the explanation, say in one plain sentence what the rule flags."""

OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "sql": {"type": "string", "description": "The SELECT, formatted across lines."},
        "explanation": {"type": "string", "description": "One sentence: what it flags."},
    },
    "required": ["sql", "explanation"],
    "additionalProperties": False,
}


class AssistantError(Exception):
    """A failure to show the person, with the HTTP status that fits it."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@dataclass
class Draft:
    sql: str
    explanation: str
    model: str
    rounds: int
    verification: Verification
    usage: dict[str, int] = field(default_factory=dict)


def supports_effort(model_id: str) -> bool:
    # Haiku 4.5 takes neither adaptive thinking nor an effort level.
    return not model_id.startswith("claude-haiku")


def _request(model: AiModel, schema: RuleSchema, messages: list[Any]) -> dict[str, Any]:
    output_config: dict[str, Any] = {"format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}}
    kwargs: dict[str, Any] = {
        "model": model.model_id,
        "max_tokens": model.max_tokens,
        "system": f"{SYSTEM_PROMPT}\n\nSCHEMA\n------\n{rule_schema.render_ddl(schema)}",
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


def _answer(response: BetaMessage) -> dict[str, str]:
    if response.stop_reason == "refusal":
        raise AssistantError(422, "Claude declined to write this rule. Try rewording it.")
    if response.stop_reason == "max_tokens":
        raise AssistantError(502, "Claude's answer was cut off. Try a shorter request.")
    text = next((b.text for b in response.content if b.type == "text"), "")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as err:
        raise AssistantError(502, "Claude's answer wasn't in the expected shape.") from err
    return {
        "sql": str(payload.get("sql", "")).strip(),
        "explanation": str(payload.get("explanation", "")),
    }


def _add_usage(total: dict[str, int], response: BetaMessage) -> None:
    usage = response.usage
    total["input_tokens"] = total.get("input_tokens", 0) + usage.input_tokens
    total["output_tokens"] = total.get("output_tokens", 0) + usage.output_tokens


def generate(
    client: anthropic.Anthropic, model: AiModel, schema: RuleSchema, request: str
) -> Draft:
    """SQL for an English requirement. Raises AssistantError, or the SDK's own
    errors for the caller to translate."""
    messages: list[Any] = [
        {
            "role": "user",
            "content": f"HDL component: {schema.component}\n\n"
            f"Write a validation rule for this requirement:\n{request}",
        }
    ]
    usage: dict[str, int] = {}
    for attempt in range(1, MAX_ATTEMPTS + 1):
        response = client.beta.messages.create(**_request(model, schema, messages))
        _add_usage(usage, response)
        answer = _answer(response)
        verdict = rule_schema.verify(answer["sql"], schema)
        if verdict.ok or attempt == MAX_ATTEMPTS:
            return Draft(
                answer["sql"], answer["explanation"], response.model, attempt, verdict, usage
            )
        # Hand the failures back for one repair pass. The whole reply goes
        # back, thinking included, as the API expects on the same model.
        messages += [
            {"role": "assistant", "content": response.content},
            {
                "role": "user",
                "content": "That query failed verification:\n- "
                + "\n- ".join(verdict.errors)
                + "\n\nRewrite it using only the schema above.",
            },
        ]
    raise AssertionError("unreachable")  # pragma: no cover


def describe_error(err: anthropic.APIError) -> tuple[int, str]:
    """An SDK error as (HTTP status for our client, message for a person)."""
    if isinstance(err, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return 503, "Claude rejected the configured API key."
    if isinstance(err, anthropic.RateLimitError):
        return 429, "Claude is busy right now. Try again in a minute."
    if isinstance(err, anthropic.NotFoundError):
        return (
            503,
            "Claude doesn't recognise the active model. Pick another on the AI assistant page.",
        )
    if isinstance(err, anthropic.APITimeoutError | anthropic.APIConnectionError):
        return 503, "Couldn't reach Claude. Try again shortly."
    if isinstance(err, anthropic.APIStatusError) and err.status_code >= 500:
        return 502, "Claude had a problem answering. Try again shortly."
    return 502, "Claude couldn't answer that request."
