"""English to PostgreSQL for validation rules, with Claude (plan §5.4).

The component's real schema goes to the model as DDL, the answer comes back
as structured JSON ({sql, explanation}), and the SQL is verified against that
same schema. If verification fails (an unknown table, anything that writes),
the errors go back to the model once for a repair pass. What the model writes
is only ever a draft: it is saved as a draft rule, tested in the sandbox and
approved by an administrator before it can run against anyone's data.
"""

import json
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from charlie.models import AiModel
from charlie.services import llm, rule_schema
from charlie.services.rule_schema import RuleSchema, Verification

# What decides whether a candidate query is acceptable. The default only
# verifies it against the schema; the NLP tab also runs it (nlp_rules).
Check = Callable[[str], Verification]

MAX_ATTEMPTS = 2  # the first answer, and one repair pass


def _now() -> float:
    """The loop's clock. Named so tests can wind it on without patching
    `time.monotonic` itself, which everything else is using too."""
    return time.monotonic()


# Models with server-side refusal fallbacks: a declined request is re-run on
# Anthropic's recommended fallback model inside the same call.

# What a validation rule has to be, in the words any model writing one is
# given. One text, because the console accepts one kind of query: a rule
# written by whatever assistant an author happens to use (`for_hand`) is
# held to exactly what the built-in one is told, and a change to what the
# library will take is a change here.
HOUSE_RULES = """A validation rule is a single read-only SELECT. Every row it returns is shown to \
the person loading the data as a finding: one record that breaks the rule. A rule \
that returns no rows means the data passed.

How to write one:
- Use only the tables and columns in the schema below; never invent a name.
- Write every name exactly as the schema spells it, double quotes included: \
PostgreSQL folds an unquoted name to lower case, so `FROM PersonName` finds \
nothing where the table is `"PersonName"`.
- Select line_number from the staging table first, so each finding points at a \
line of the HDL file, then the columns that explain the finding.
- PostgreSQL dialect: `~` and `!~` for regular expressions, btrim() for \
whitespace, CURRENT_DATE for today, `||` to concatenate.
- A required-value check treats blanks as missing: `col IS NULL OR btrim(col) = ''`.
- To check a value exists in reference data, LEFT JOIN the reference table and \
test the joined side for NULL.
- One statement, no trailing semicolon, nothing that writes.
- Uppercase keywords, one clause per line."""

OPENING = "You write PostgreSQL validation queries for Oracle HCM Data Loader (HDL) data."

# The prompt asks for the JSON shape in words as well as through each
# provider's own structured-output mechanism. Anthropic and OpenAI are held
# to a schema; a model that ignores the one it is given has still been told,
# and an answer in prose is what `_answer` can only report as a shape it did
# not expect.
SYSTEM_PROMPT = f"""{OPENING}

{HOUSE_RULES}

In the explanation, say in one plain sentence what the rule flags.

Answer with one JSON object and nothing else: no prose around it and no
code fence. {{"sql": "the SELECT", "explanation": "one sentence"}}.
"""


def for_hand(ddl: str, staging: str) -> str:
    """The same instructions, for a model this console is not talking to.

    An author with a ChatGPT, Gemini or Claude window open has everything
    needed to write the rule except the one thing only this console knows:
    what the tables are called and how they are spelt. Copying that out by
    hand is where a rule comes back naming `personnumber`, which PostgreSQL
    folds and the component has not got.

    So it is handed over whole - the house rules above and the schema as
    DDL, the same two things the built-in assistant is given - and the
    answer is asked for as SQL rather than as the JSON a program reads.

    One thing is said here that the built-in assistant is not told: the
    wildcard. A rule written with `{component}` can be moved or widened
    without an edit, which is the difference between one rule and a copy of
    it per component, and an author who does not know the brace exists never
    writes it. `staging` is the table it stands for, spelt as a rule has to
    spell it, so the offer can be made concretely.
    """
    return f"""{OPENING}

{HOUSE_RULES}

THE {{component}} WILDCARD
This console reads one brace of its own. `{{component}}` stands for the table
holding the rows being validated - here, {staging} - and is filled in with
that table's name, already quoted, every time the rule is read or run. So
`FROM {{component}}` and `FROM {staging}` run identically today, and only the
first still runs if the rule is later moved to another component or widened
to a whole business object. Prefer `{{component}}`, and never put quotes
round it: it arrives quoted. Alias it like any table - `FROM {{component}} p`
- and write `p."PersonNumber"` after that.

Answer with the SELECT alone in one SQL code block, then one plain sentence
under it saying what the rule flags. Ask me about anything in the
requirement the schema does not settle.

SCHEMA
------
{ddl}
"""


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


# Re-exported: the console asks whether a model takes an effort level,
# and which models do is the provider's business, not the prompt's.
supports_effort = llm.supports_effort


def _ask(key: str, model: AiModel, ddl: str, messages: list[Any]) -> llm.Reply:
    """The call as it is really made. Takes rendered DDL rather than a schema
    so trying a model sends exactly these settings: the effort, the adaptive
    thinking and the fallback beta are the parts a newly added model is most
    likely to reject, so a try that skipped them would pass for a model that
    then failed on the first real request."""
    system = f"{SYSTEM_PROMPT}\n\nSCHEMA\n------\n{ddl}"
    return llm.ask(model, key, system, messages, OUTPUT_SCHEMA)


def _snippet(text: str) -> str:
    """The start of what came back, on one line.

    An answer that will not parse is the one failure a person cannot do
    anything about without seeing it: a model apologising in prose, or asking
    a question back, is a different problem from one returning broken JSON.
    """
    flat = " ".join(text.split())
    return flat[:120] + ("…" if len(flat) > 120 else "")


def _answer(response: llm.Reply) -> dict[str, str]:
    # Whoever answered, named as `llm.describe` names them: the model library
    # holds Anthropic, OpenAI and Gemini models, and a Gemini answer reported
    # as Claude's sends an administrator looking in the wrong place.
    who = llm.provider_name(response.provider)
    if response.stop_reason == "refusal":
        raise AssistantError(422, f"{who} declined to write this rule. Try rewording it.")
    if response.stop_reason == "max_tokens":
        raise AssistantError(502, f"{who}'s answer was cut off. Try a shorter request.")
    text = llm.unwrap(response.text)
    if not text.strip():
        raise AssistantError(502, f"{who} answered with nothing at all. Try the model again.")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as err:
        raise AssistantError(
            502, f"{who}'s answer wasn't in the expected shape. It began: {_snippet(text)}"
        ) from err
    if not isinstance(payload, dict):
        raise AssistantError(
            502, f"{who}'s answer wasn't in the expected shape. It began: {_snippet(text)}"
        )
    return {
        "sql": str(payload.get("sql", "")).strip(),
        "explanation": str(payload.get("explanation", "")),
    }


def _add_usage(total: dict[str, int], response: llm.Reply) -> None:
    for name, count in response.usage.items():
        total[name] = total.get(name, 0) + count


def generate(
    key: str,
    model: AiModel,
    schema: RuleSchema,
    request: str,
    check: Check | None = None,
    rounds: int = MAX_ATTEMPTS,
    seen: Callable[[Verification, str, str, str], None] | None = None,
    budget_seconds: float | None = None,
) -> Draft:
    """SQL for an English requirement, corrected by its own errors.

    The same model is asked again each round, with the query it wrote and
    exactly what was wrong with it, until the check passes or the rounds run
    out. `check` decides what "wrong" means: by default only that the SQL
    verifies against the schema, while the Rules library's NLP tab also runs
    it in the sandbox against test rows, so what comes back here is a real
    failure to execute rather than only a naming mistake.

    `budget_seconds` bounds the whole loop, not one call. A round is a model
    call plus whatever `check` does, and several of them can outlast the
    proxy in front of the API - which would drop the connection with the
    work already paid for. So a new round is only started if there is time
    for it; otherwise the best answer so far is returned, with its errors,
    and the caller can ask again.

    Raises AssistantError, or the SDK's own errors for the caller to
    translate. `seen` is called with each round as it happens, so a caller
    can show the trail even when the last round still fails.
    """
    verify: Check = check or (lambda sql: rule_schema.verify(sql, schema))
    messages: list[Any] = [
        {
            "role": "user",
            "content": f"HDL component: {schema.component}\n\n"
            f"Write a validation rule for this requirement:\n{request}",
        }
    ]
    ddl = rule_schema.render_ddl(schema)
    usage: dict[str, int] = {}
    started = _now()
    last = max(rounds, 1)
    for attempt in range(1, last + 1):
        response = _ask(key, model, ddl, messages)
        _add_usage(usage, response)
        answer = _answer(response)
        verdict = verify(answer["sql"])
        if seen:
            seen(verdict, answer["sql"], answer["explanation"], response.model)
        spent = _now() - started
        out_of_time = budget_seconds is not None and spent >= budget_seconds
        if verdict.ok or attempt == last or out_of_time:
            if out_of_time and not verdict.ok:
                verdict.errors.append(
                    f"Charlie stopped after {attempt} of {last} attempts "
                    f"({spent:.0f}s). Ask again to keep going."
                )
            return Draft(
                answer["sql"], answer["explanation"], response.model, attempt, verdict, usage
            )
        # Hand the failures back for another pass. The whole reply goes back,
        # thinking included, as the API expects on the same model.
        messages += [
            {"role": "assistant", "content": response.text},
            {
                "role": "user",
                "content": "That query was rejected:\n- "
                + "\n- ".join(verdict.errors)
                + "\n\nRewrite it using only the schema above, fixing exactly these.",
            },
        ]
    raise AssertionError("unreachable")  # pragma: no cover


# --------------------------------------------------------- trying a model
# A toy component, so trying a model costs almost nothing and still proves
# the whole shape works: the settings are accepted, JSON comes back in the
# agreed form, and the SQL it holds is the kind of thing a rule is made of.
TRY_DDL = """CREATE TABLE "PersonName" (
  line_number     integer,
  "PersonNumber"  varchar(30),
  "LastName"      varchar(150)
);"""
TRY_REQUEST = "Flag any record that has no last name."


@dataclass
class Attempt:
    """One pass at a model, as the page shows it."""

    model: str
    sql: str
    explanation: str
    ms: int
    ok: bool
    errors: list[str] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)


def try_model(key: str, model: AiModel) -> Attempt:
    """Asks the model for one trivial rule, with the settings the real call
    uses. Saves nothing; the answer is only shown."""
    started = time.monotonic()
    response = _ask(key, model, TRY_DDL, [{"role": "user", "content": TRY_REQUEST}])
    usage: dict[str, int] = {}
    _add_usage(usage, response)
    answer = _answer(response)
    return Attempt(
        model=response.model,
        sql=answer["sql"],
        explanation=answer["explanation"],
        ms=int((time.monotonic() - started) * 1000),
        ok=bool(answer["sql"]),
        usage=usage,
    )
