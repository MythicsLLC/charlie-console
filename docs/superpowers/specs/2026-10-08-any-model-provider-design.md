# Any model, configured from the console

- **Status:** Design approved in conversation (2026-10-08); built in the same
  pass at the author's instruction, so no separate implementation plan
- **Roadmap:** `docs/PRODUCTION_PLAN.md` §5.4 (the SQL assistant)
- **Migrations:** `a0021_drop_seeded_models` (done),
  `a0022_model_providers`, additive per §9

## Goal

An administrator adds whichever model they want — Gemini, OpenAI, Anthropic,
a gateway — and configures all of it from the console.

Today they can add the row and nothing else. `AiModel` holds a name, a model
id, a role, an effort and a token limit; where to send the request and what
to authenticate with are not its business, because `services/assistant.py`
imports the Anthropic SDK (`:17`) and threads `anthropic.Anthropic` through
every call (`:143`, `:259`), with the key coming from `ANTHROPIC_API_KEY` in
the server's environment (`config.py:99`).

So a console whose active model is `gemini-2.5-flash` shows "Set
ANTHROPIC_API_KEY in the server's .env before trying a model", and would
still fail with that key set, because the request would go to Anthropic in
Anthropic's format asking for a Gemini model.

`a0021` already removed the three models `a0004` seeded, so the library
starts empty and holds only what an administrator put there.

## Decisions

| Question | Decision |
| --- | --- |
| Where the key lives | Its own table, `ai_model_secrets`, sealed with the keyring `services/secrets.py` already uses, under the AAD `model:<id>`. The same reasoning `PodSecret` carries: "its own table so that pod rows, API models and audit snapshots never carry it". It is written from the console and never read back to the browser. |
| The environment variable | Kept, as a fallback for an **Anthropic** model with no key of its own, so an install working today keeps working after upgrading. Every other provider must carry its own key: two places to look for a credential is one too many, and a Gemini model silently reaching for `ANTHROPIC_API_KEY` would be absurd. |
| Why a provider field at all | A curl gives the request; it does not say where the answer is in the reply. Anthropic returns `content[0].text`, OpenAI `choices[0].message.content`, Gemini `candidates[0].content.parts[0].text`. `provider` picks the request **and** response shape; everything account-specific comes from the curl or the form. |
| Anthropic's path | Unchanged, still over the `anthropic` SDK. Its adaptive thinking, effort and fallback betas are features this console already uses (`assistant._request`), and rewriting that path in raw HTTP to gain uniformity would lose them. |
| Other providers | `httpx2`, already a dependency for the Oracle client. One request builder and one reply reader per provider, which is all they differ by. |
| Asking for JSON | Each provider in its own way: Anthropic's `output_config` json_schema as today, OpenAI's `response_format`, Gemini's `generationConfig.responseSchema`. The reply is then parsed leniently — a fenced code block is unwrapped — because a model that ignores the instruction is a likelier failure than one that cannot be asked. |
| Effort and thinking | Anthropic only, as now. For another provider they are left off rather than approximated: a setting that silently means nothing is worse than one that is plainly not offered. |
| The base URL | Stored per model, defaulted per provider when the form leaves it empty, so a gateway or a self-hosted endpoint needs no code change. |
| Extra headers | Kept as jsonb, from the curl, minus whichever header carried the key. |

## The schema

`a0022_model_providers`.

`ai_models` gains:

| Column | Type | Why |
| --- | --- | --- |
| `provider` | varchar(20), default `anthropic` | `anthropic`, `openai` or `gemini`; the default keeps every existing row behaving as it does today |
| `base_url` | varchar(300), default `""` | empty means the provider's own |
| `headers` | jsonb, default `{}` | what the curl carried besides the key |

`ai_model_secrets`, mirroring `pod_secrets`:

| Column | Type |
| --- | --- |
| `model_id` | FK → `ai_models.id`, CASCADE, PK |
| `key_version` | varchar(20) |
| `nonce` | bytea(12) |
| `ciphertext` | bytea |
| `set_by` | varchar(120) |
| `set_at` | timestamptz |

## The shim

`services/llm.py` has one job: ask a model for JSON and give back its text.

```python
def ask(model: AiModel, key: str, system: str, messages: list[Message], schema: dict) -> Reply
```

`Reply` carries the text, the model id that answered and the stop reason.
Errors come back as `LlmError` with the same shape `assistant.describe_error`
already produces, so the console's messages do not change: a bad key still
reads as a bad key, a rate limit as a rate limit, a timeout as a timeout.

`assistant.py` and `nlp_rules.py` call `ask` instead of building an Anthropic
request. The two SDK call sites (`assistant.py:185`, `:263`) become one each.

## The curl parser

`services/curl.py` reads a pasted command and returns what the form needs:

- the URL, split into a base and whatever path the provider wants;
- `-H` headers, with `x-api-key`, `Authorization: Bearer …` or Gemini's
  `?key=` taken out as the key;
- `-d` / `--data` / `--data-raw` JSON, for the model id and a token limit if
  it names one;
- the provider, inferred from the host and the auth header, and overridable
  in the form.

What it cannot find it leaves alone. A curl that cannot be read at all is
refused with the reason, because a parser that half-fills a form quietly is
worse than one that says it did not understand.

## The console

The model form gains **Provider**, **Base URL**, **API key** (write-only,
showing only whether one is stored) and **extra headers**. Above them, a box
to paste a curl, which fills the rest in.

The "Set ANTHROPIC_API_KEY" banner becomes "This model has no API key", with
a link to the model, since the key is now the model's rather than the
server's.

## Errors and edges

- **No key, no env fallback** — trying the model answers 400 saying which
  model needs one, rather than a provider error page.
- **A key that no longer opens** (`SecretError`, a rotated keyring) — the
  model reports it needs its key set again; the row is not deleted.
- **A provider's error body** — read for a message where it has one, and
  reported as the status class otherwise. Never logged: an error body can
  echo the request, and the request carries the key.
- **Deleting a model** takes its secret with it, by cascade.
- **An install with `ANTHROPIC_API_KEY` set and Anthropic models** keeps
  working untouched; that is what the fallback is for.

## Testing

- **Unit** — the curl parser: each auth style, a body with and without a
  token limit, a URL with a query key, an unreadable command.
- **Unit** — the shim: each provider's request shape, each provider's reply
  read back, a fenced reply unwrapped, each error class mapped.
- **Unit** — the secret: sealed, revealed, cleared, and that the model row
  and its API model carry no ciphertext.
- **API** — adding a model with a key, trying it with a stubbed provider,
  the 400 with no key, and that the key is never returned.
- **E2E** — paste a curl, see the form fill, save the model.
