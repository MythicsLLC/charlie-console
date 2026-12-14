# Charlie — Production Plan

How to turn the Charlie Console mockup into a production application that runs
in a new Git repository.

| | |
| --- | --- |
| **Status** | Draft for review |
| **Owner** | Venkataraman TB |
| **Date** | 2026-09-27 |
| **Source** | `mockup/` in this repo: the clickable mockup |

---

## 1. What Charlie does

Charlie is a console for preparing, validating and loading Oracle HCM data
through HCM Data Loader (HDL). A consultant takes a customer's Excel workbook
for a business object, such as Worker, and does the following:

1. Maps its columns to HDL components and attributes.
2. Checks it against validation rules and against what the Oracle instance
   already holds.
3. Produces the `.dat` file.
4. Pushes the file to the customer's pod and follows the load through to the
   end.

Administrators run the pods, workspaces, libraries and users. Customers see a
read-only audit of what was loaded into their own pods.

### Roles

| Role | Can do |
| --- | --- |
| **Administrator** | Everything: pods, users, workspaces, HDL / Report / Rule libraries, rule approval, AI assistant settings |
| **Analyst** | Work inside assigned workspaces, write rules (these need approval), validate, generate and push DAT files, read logs |
| **Customer** | Read-only dashboard and audit for their own pods |

---

## 2. Where the mockup is today

The mockup works end to end in the browser, but most of what sits behind it is
simulated.

| Area | Mockup today | Production needs |
| --- | --- | --- |
| **Frontend** | About 9,600 lines of vanilla ES modules; HTML-string rendering; separate light and dark layouts | A typed, component-based SPA with a design system; **one layout** (the light one) in both themes |
| **Backend** | About 3,500 lines of Python on the standard library `http.server`; one `ROUTES` table | A production web framework, validation, OpenAPI |
| **Storage** | One JSON document (`data/state.json`) behind a process lock | PostgreSQL with migrations |
| **Journey state** | Per-component step progress, validation results and the DAT queue live **only in browser memory** (`web/js/hdl.js`) and are lost on reload | Persisted server-side, per workspace and component |
| **Auth** | None. The user is the `X-Charlie-User` header | SSO (OIDC), sessions, server-enforced RBAC |
| **Pod credentials** | Only a `secret_set` flag; the Test button is a mock handshake | Secrets in a vault; real handshake |
| **Oracle HCM push** | `server/uploads.py` simulates UCM upload → `createFileDataSet` → polling, derived from time | Real REST calls, background jobs, retries |
| **BI Publisher reports** | Canned catalog and results (`reportLibraryData.js`) | Real BIP catalog browsing and `runReport` |
| **Rules** | SQL is stored and statically verified but **never executed**; findings come from a hash | Executed in a sandboxed PostgreSQL staging schema |
| **Excel workbooks** | File names only; no parsing | Upload, parse, store, transform |
| **AI SQL assistant** | Claude call written (`server/ai.py`), never exercised; offline template fallback | Configured, rate-limited, audited |
| **Audit and logs** | Derived from the simulated uploads | Append-only, tamper-evident, retained |
| **Tests** | Node unit tests (journey, queue, library) plus 2 Python test files | Unit, API, integration and E2E suites in CI |

### Keep as-is: parts of the mockup that are worth carrying over

- **The domain model:** pods, workspaces, HDL structure (module → business object
  → component), rules with Draft → Configured → Approved states, runs and uploads.
- **The server-side rules already enforced:**
  - only administrators create workspaces and pods;
  - analysts are scoped by workspace membership;
  - only approved rules can be attached;
  - customers only reach `get_state`, `list_uploads` and `get_upload`.
- **The upload lifecycle:** `server/uploads.py` already follows the real HDL REST
  sequence and status vocabulary. A real client can replace its `snapshot()`.
- **The journey:** the 9 steps and their status logic (`web/js/views/journey/status.js`),
  which is pure and unit-tested.
- **The UX decisions:** the business-object screen, Create DAT file, Push to
  cloud with live status, Audit, Logs and the customer dashboard.
- **The light theme's look, exactly:** tokens, type, spacing and every
  component are specified in **Part B** below. The mockup's dark-only layout
  (Apple-style top bar, workbench, `web/css/dark.css`, `web/js/views/dark/`) is
  **not** carried over.

---

## 3. Target architecture

```
                    ┌──────────────────────────────┐
  Browser  ───────▶ │  Web app (React + TS, Vite)  │  static, served by CDN / nginx
                    └──────────────┬───────────────┘
                                   │ HTTPS, JSON (OpenAPI-typed client)
                    ┌──────────────▼───────────────┐
  IdP (OIDC) ◀────▶ │  API (FastAPI)               │  RBAC, validation, audit
                    └──┬──────────┬─────────┬──────┘
                       │          │         │ enqueue
              ┌────────▼──┐  ┌────▼─────┐ ┌─▼──────────────────┐
              │ PostgreSQL│  │ Object   │ │ Workers (Arq/Celery)│
              │ app + rule│  │ storage  │ │ HDL push + polling  │
              │ sandbox   │  │ (xlsx,   │ │ BIP report runs     │
              └───────────┘  │  .dat)   │ │ rule execution      │
                             └──────────┘ └──┬─────────────────┘
                                             │ HTTPS (per-pod creds from vault)
                                    ┌────────▼─────────┐
                                    │ Oracle HCM pods  │
                                    │ UCM · HDL REST · │
                                    │ BI Publisher     │
                                    └──────────────────┘
```

### Recommended stack

| Layer | Choice | Why |
| --- | --- | --- |
| **Frontend** | React 19 + TypeScript + Vite; TanStack Query; React Router | The mockup's pages map one-to-one onto routes and components; types catch the state bugs HTML strings hide |
| **UI** | Own component library that reproduces the mockup's **light theme** exactly (Part B), with one dark colour set on the same layout; Radix primitives for accessibility | Keeps the look already agreed; Radix covers focus traps, menus and dialogs |
| **Diagrams** | React Flow (already used for report mapping) | Already chosen |
| **API** | Python 3.12 + FastAPI + Pydantic v2 | The mockup is Python already; `server/api.py` handlers port almost directly; OpenAPI for free |
| **ORM / migrations** | SQLAlchemy 2 + Alembic | Standard, well supported |
| **Database** | PostgreSQL 16 | App data, plus a separate schema per validation run for rule execution |
| **Jobs** | Arq (Redis) or Celery | HDL polling and report runs are long-running and must survive restarts |
| **Files** | S3-compatible object storage (OCI Object Storage fits the Oracle context) | Customer workbooks and generated `.dat` files |
| **Secrets** | OCI Vault / Azure Key Vault / HashiCorp Vault | Pod service-account passwords never touch the database |
| **Auth** | OIDC (Entra ID or Okta), server-side session cookie | Enterprise SSO; no passwords in Charlie |
| **Observability** | OpenTelemetry traces, structured JSON logs, Sentry, Prometheus metrics | Every Oracle call is traceable from UI click to response |
| **Packaging** | Docker images; Compose for local; Kubernetes or a managed container service for prod | |
| **IaC** | Terraform | Repeatable environments |
| **CI/CD** | GitHub Actions | |

> **Decision needed:** if the team would rather keep the frontend framework-free,
> the mockup's modules can be moved to TypeScript as they are. That is less work
> up front, but every page keeps its hand-written DOM handling. React is
> recommended.

---

## 4. Domain model (first cut)

| Table | Key columns |
| --- | --- |
| `users` | id, idp_subject, email, display_name, role (`admin`/`analyst`/`customer`), active |
| `pods` | id, name, customer, env, base_url, service_account, secret_ref (vault path), reachable_at |
| `customer_pods` | user_id, pod_id |
| `workspaces` | id, name, pod_id, created_by, created_at |
| `workspace_members` | workspace_id, user_id |
| `hdl_modules` / `hdl_business_objects` / `hdl_components` | catalog tree, order, parent component, active / mandatory flags |
| `hdl_templates` | component_id, attributes (jsonb), file_key, uploaded_by, uploaded_at |
| `workspace_structure` | workspace_id, component_id |
| `component_progress` | workspace_id, component_id, step, attributes_reviewed, source_key_values (jsonb), excel_transformed, oracle_fetched, validated_at, dat_reviewed — **replaces browser-only `hdl.js`** |
| `customer_workbooks` | workspace_id, business_object_id, file_key, sheet map, uploaded_by, uploaded_at |
| `rules` | id, name, component_id / generic, sql, binds (jsonb — the bind variables its SQL names, each with a description and the value it is configured with), mode (`build`/`describe`/`sql`), state, author_id, approved_by, rejection_note |
| `workspace_rules` | workspace_id, rule_id, active, bind_values (jsonb — kept, unread: a bind variable's value is the rule's, in the library) |
| `reports` | id, name, catalog_path, category (`validation`/`lookup`/`mandatory`), table_name (the table it fills, and the name rules read it by), params (jsonb), columns (jsonb — the shape its last run returned) |
| `report_mappings` | workspace_id, component_id, report_id, edges (jsonb) |
| `pod_reference_data` | pod_id, table_name, report_id, columns (jsonb), rows (jsonb), row_count, loaded_by, loaded_at |
| `runs` / `run_results` | per-rule findings, record counts, status |
| `dat_files` | workspace_id, business_object_id, components, file_key, checksum, created_by |
| `uploads` | dat_file_id, pod_id, ucm_content_id, request_id, status, counts, started_by, started_at, finished_at |
| `api_calls` | upload_id, method, path, status, summary, latency_ms, at — **what the Logs page shows** |
| `audit_events` | actor_id, action, entity, entity_id, before / after (jsonb), at, ip — append-only |

---

## 5. Integrations to make real

### 5.1 Oracle HCM Data Loader push
Replace `server/uploads.py`'s simulated `snapshot()` with a worker job that
does the following:

1. **Build the business-object `.dat`** from the validated components, then
   store it and record its checksum.
2. **Upload it to UCM** (the Base64 `.zip` via the HDL `uploadFile` action or the
   UCM web service) and capture the `ContentId`.
3. **Submit it** with `POST …/dataLoadDataSets` (`createFileDataSet`) and capture
   the `RequestId`.
4. **Poll** `GET …/dataLoadDataSets/{RequestId}` with backoff until the import
   and load phases finish. Record every call in `api_calls`.
5. **Fetch the error and success counts** and the per-line messages for the
   Audit view.

Retries, idempotency (one active upload per BO per pod) and a cancel action
are required.

### 5.2 BI Publisher
- Browse the catalog (`CatalogService.getFolderContents`).
- Read report parameters.
- Run reports (`ExternalReportWSSService.runReport`) for lookups, mandatory
  fields, Oracle data comparison and report mapping.

Results are cached per pod with a "loaded at" stamp.

### 5.3 Rule execution
For each run:

1. Load the transformed workbook rows into a **fresh staging schema** for the
   run.
2. Execute each approved rule under these limits:
   - a role that can only `SELECT` from that schema;
   - a `statement_timeout`;
   - a row cap.
3. Parse each rule's SQL with `sqlglot` before running it, and reject anything
   that is not a single `SELECT`. The mockup's `verify_sql` already sketches this.

### 5.4 Claude SQL assistant
- Keep `server/ai.py`'s design: schema-as-DDL prompt, structured output and a
  repair pass.
- Use the current Claude model (see `CLAUDE_MODEL` in configuration below).
- Put the API key in the vault.
- Rate-limit per user, and store every prompt and response in `audit_events`.

### 5.5 Excel
- Upload with a size limit and a type check.
- Parse with `openpyxl`, matching one sheet to each component.
- Show a column preview.
- The transform step writes the reshaped rows back to object storage.

---

## 6. Security and compliance

- **Authentication.** OIDC login.
  - Session cookies are `HttpOnly`, `Secure` and `SameSite=Lax`.
  - Every state-changing request is CSRF-protected.
- **Authorisation.**
  - Every handler checks role and scope on the server. The mockup's
    `authorize()`, `require_workspace()` and `CUSTOMER_ROUTES` become
    dependencies.
  - The UI only hides what the API already refuses.
- **Tenant isolation.**
  - Customer users see only their pods.
  - Analysts see only their workspaces.
  - Both are enforced in queries, not after them, and covered by tests.
- **Secrets.** Pod passwords and API keys live only in the vault. The database
  holds references.
- **Data protection.**
  - Customer workbooks contain personal data. Encrypt them at rest, set a
    retention period and a purge job, and never log row contents.
  - Show a PII notice on upload.
- **Transport and headers.** TLS everywhere, HSTS, a strict CSP (no inline
  script) and rate limiting on login and AI endpoints.
- **Audit.** Append-only `audit_events` covering who did what and when, with
  before and after values. Export to the SIEM.
- **Dependencies.** Dependabot, `pip-audit`, `npm audit` and image scanning
  (Trivy) in CI.
- **Reviews.** A threat model before the first customer pod is connected, and a
  pen test before go-live.

---

## 7. Quality bar

| Suite | Tooling | Covers |
| --- | --- | --- |
| **Unit (web)** | Vitest | Journey status, queue, library helpers. Port the existing `tests/*.test.mjs`. |
| **Unit (API)** | pytest | Handlers, permissions, rule parsing. Port `tests/test_*.py`. |
| **Integration** | pytest + Testcontainers (Postgres, Redis, MinIO) | DB, jobs, file flow |
| **Contract** | Recorded Oracle HCM / BIP responses | Push and poll without a live pod |
| **E2E** | Playwright | Admin, analyst and customer journeys, in light and dark |
| **Accessibility** | axe in Playwright | Every page, both themes |
| **Load** | k6 | Concurrent validations and pushes |

CI gates:
- lint (ruff, eslint), format (black / prettier) and type-check (mypy, tsc);
- the test suites above pass;
- coverage of at least 80% on the API;
- no high or critical CVEs.

---

## 8. New repository

### 8.1 Layout

```
charlie/
├── apps/
│   ├── web/                 # React + TS (Vite)
│   └── api/                 # FastAPI app
│       ├── charlie/
│       │   ├── routers/     # one per area: pods, workspaces, rules, uploads …
│       │   ├── services/    # hdl_push, bip, rule_runner, excel, ai
│       │   ├── models/      # SQLAlchemy
│       │   ├── schemas/     # Pydantic
│       │   ├── auth/
│       │   └── workers/
│       ├── migrations/      # Alembic
│       └── tests/
├── packages/
│   └── ui/                  # shared tokens + components (light / dark)
├── infra/
│   ├── docker/
│   ├── compose.yaml         # local: api, web, postgres, redis, minio
│   └── terraform/
├── docs/
│   ├── adr/                 # architecture decision records
│   ├── runbooks/
│   └── PRODUCTION_PLAN.md   # this file
├── mockup/                  # the current mockup, frozen, for reference
├── .github/
│   ├── workflows/           # ci.yml, deploy.yml
│   ├── CODEOWNERS
│   └── pull_request_template.md
├── .editorconfig
├── .gitignore
└── README.md
```

### 8.2 The repository

**`MythicsLLC/charlie-console`** (private) — https://github.com/MythicsLLC/charlie-console

It starts with:

- `docs/PRODUCTION_PLAN.md`: this file.
- `mockup/`: the working mockup, frozen as the reference. Run it with
  `python mockup/run.py`, then open http://127.0.0.1:8420.

The production app is then built next to it, following the layout in §8.1.

```bash
git clone https://github.com/MythicsLLC/charlie-console.git
cd charlie-console
python mockup/run.py --open        # the reference UI, for side-by-side work
```

### 8.3 Conventions

- **Branches:** protect `main`; require a PR, 1 review and green CI.
- **History:** squash-merge; Conventional Commits (`feat:`, `fix:`, `chore:`).
- **Branch names:** `feat/<area>-<thing>`, `fix/<issue>`.
- **Records:** an ADR for every lasting decision (the stack, auth, job runner).
- **Ownership:** `CODEOWNERS` per app; issue templates for bug, feature and chore.
- **Versioning:** SemVer tags; a changelog generated from commits.

### 8.4 Don't commit

`data/state.json`, `.env*`, `__pycache__/`, `node_modules/`, `.playwright-mcp/`,
screenshots, customer workbooks and anything containing pod credentials.

---

## 9. Environments and release

| Env | Purpose | Data | Oracle |
| --- | --- | --- | --- |
| **local** | Development | Seed (from the mockup's `seed.json`) | Recorded responses |
| **dev** | Integration, every merge to `main` | Seed | One non-prod test pod |
| **staging** | Release candidates, UAT | Anonymised copy | Customer UAT pods |
| **prod** | Live | Real | Customer pods |

- **Delivery:** build once and promote the same image through the environments.
  Migrations run as a separate step before rollout.
- **Rollouts:** use feature flags for anything that pushes to a customer pod.
- **Rollback:** the previous image stays deployable, and database migrations are
  backwards-compatible for one release.

### Configuration (env vars, secrets from the vault)

`DATABASE_URL`, `REDIS_URL`, `OBJECT_STORE_*`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
`OIDC_CLIENT_SECRET`, `SESSION_SECRET`, `VAULT_*`, `ANTHROPIC_API_KEY`,
`CLAUDE_MODEL` (default `claude-sonnet-5`), `SENTRY_DSN`, `OTEL_EXPORTER_OTLP_ENDPOINT`.

---

## 10. Roadmap

Each phase ends with something demoable in `dev`.

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| **0. Foundations** (1–2 wks) | Repo, CI, Compose stack, FastAPI skeleton, React shell with light / dark tokens, OIDC login, ADRs | Sign in, see the empty shell, CI green |
| **1. Core data** (2–3 wks) | Postgres models and migrations for users, pods, workspaces, HDL library, rules; port `api.py` handlers and permissions with tests | Admin manages pods, users, workspaces and libraries; analyst scoping enforced |
| **2. Journey** (3–4 wks) | Server-side `component_progress`; Customer Data workbook upload and parse; attributes, keys, transform; BO screen | Progress survives reload and is shared across users |
| **3. Rules and validation** (2–3 wks) | Rule approval flow, sandboxed execution, runs and findings, AI assistant live | Real findings from real rows |
| **4. Oracle integration** (3–4 wks) | Vault-backed pod creds, real handshake, BIP reports, DAT generation, HDL push + polling worker, Logs | A DAT loads into a test pod with live status |
| **5. Audit and customer** (1–2 wks) | Audit page, customer role and dashboard, audit export | Customer sees only their pods, with real history |
| **6. Hardening** (2–3 wks) | Security review, pen test, load test, accessibility pass, runbooks, backups and restore drill, SLOs and alerts | Go-live checklist signed off |

---

## 11. Go-live checklist

- [ ] SSO enforced; no header-based identity anywhere
- [ ] Every endpoint has a permission test for each role
- [ ] Pod secrets only in the vault; rotation documented
- [ ] Rule execution sandbox reviewed; timeouts and row caps set
- [ ] PII: encryption at rest, retention and purge job, access logged
- [ ] Backups automated; restore tested
- [ ] Dashboards and alerts for API errors, job failures and Oracle latency
- [ ] Runbooks: stuck upload, pod unreachable, credential rotation, rollback
- [ ] E2E suite green in staging against a real UAT pod
- [ ] Accessibility (WCAG 2.2 AA) passed in light and dark
- [ ] Pen-test findings closed or accepted

---

## 12. Open questions

1. **Hosting:** OCI, Azure or AWS? This drives the vault, object store and IdP choices.
2. **Identity provider:** Entra ID or Okta? Are customer users in the same tenant?
3. **Tenancy:** one Charlie per customer, or one shared instance for all customers?
4. **Data retention:** how long are customer workbooks and DAT files kept?
5. **UCM route:** the HDL `uploadFile` REST action or the UCM SOAP web service,
   per customer pod version.
6. **Frontend:** React (recommended) or keep framework-free TypeScript? See §3.
7. ~~Deliverable: which layout for dark mode?~~ **Decided:** the light theme's
   layout and styling in both themes; dark mode only swaps colours (Part B §B2).

---

# Part B — UI specification: clone the mockup exactly

This part is the brief for rebuilding the mockup's interface **pixel for
pixel** in the production app. The mockup's own stylesheets remain the source
of truth for anything not listed here. They are kept in the repo under
`mockup/web/css/`:

- `tokens.css`
- `base.css`
- `layout.css` (light section only)
- `components.css`

## B1. The one rule about themes

**Both themes use the light theme's layout and styling.** Dark mode changes
**colours only**. Everything else is identical in both themes:

- the right-hand sidebar, the top bar and the HDL structure tree panel;
- the stepper, panels, tables, dialogs and every component;
- fonts, sizes, spacing, radii and motion.

**Do not port** any of the mockup's dark-only work:

| Mockup file / selector | What it is | In production |
| --- | --- | --- |
| `web/css/dark.css` | Apple-style dark restyle of every component | **Drop** |
| `web/css/layout.css`, section "Dark theme: global top bar" | Sidebar turned into a top bar with flyouts | **Drop** |
| `web/js/views/dark/*` (workbench, pages) | Dark-only page layouts (`renderDark`, `mountDark`) | **Drop** |
| `.dk-*` classes, `.dk-only`, the Ctrl K palette button | Dark-only controls | **Drop** (a search palette can come later, in both themes) |
| Dark block in `tokens.css` (`#000`, `#1C1C1E`, SF Pro, 10/16/22 radii) | Apple dark palette | **Replace** with §B2.2 |

How the theme is chosen:

- Follow `prefers-color-scheme` by default.
- The user can override it with the 🌙 / ☀ button in the top bar. Store the
  choice per user, on the server.
- Implement it as a `data-theme="light|dark"` attribute on `<html>`, with
  tokens as CSS custom properties.

## B2. Design tokens

### B2.1 Light: exact values from the mockup

```css
:root {
  --bg: #F3F5F8;               /* app background, behind every card   */
  --surface: #FFFFFF;          /* cards, panels, sidebar, top bar      */
  --surface-2: #EBEEF3;        /* hover, table header, modal footer    */
  --surface-sunken: #E6E9F0;
  --border: #DDE2EA;
  --border-strong: #C6CCD8;    /* inputs, secondary buttons            */
  --text: #14171F;
  --text-secondary: #525A68;   /* 6.95:1 on white, 5.89:1 on the tints */
  --text-tertiary: #626A78;    /* labels, meta, placeholders; 5.45/4.62 */
  --accent: #2952E3;           /* primary fill, active tree node, dots */
  --accent-text: #2952E3;      /* NEW: links / active labels (= accent in light) */
  --accent-hover: #1F42BD;
  --accent-soft: #E7ECFC;      /* active nav item, tint buttons, chips */
  --accent-contrast: #FFFFFF;
  --success: #177A46;  --success-soft: #E3F5EA;   /* 4.76:1 on its tint */
  --warning: #985D00;  --warning-soft: #FBF0DC;   /* 4.78:1 on its tint */
  --danger:  #C4302F;  --danger-soft:  #FBE7E6;   /* 4.62:1 on its tint */
  --status-contrast: #FFFFFF;  /* NEW: text on a --success/--danger fill */
  --code-bg: #12151C;  --code-text: #E7E9EE;  --code-border: #262B36;
  --code-dim: #80889A;         /* NEW: quiet text on the code surface */
  --shadow-sm: 0 1px 2px rgba(20,23,31,.06);
  --shadow-md: 0 6px 20px rgba(20,23,31,.08);
  --shadow-lg: 0 20px 48px rgba(20,23,31,.16);
  --radius-sm: 8px;  --radius-md: 12px;  --radius-lg: 18px;
  --font-body: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --font-mono: 'IBM Plex Mono', Consolas, 'SFMono-Regular', monospace;
  color-scheme: light;
}
```

### B2.2 Dark: same layout, dark colours

This set is **new**: it is derived from the light palette's hues, not taken
from the mockup's Apple dark palette. Fonts, radii and spacing are unchanged
from light. Only colours and shadows differ.

```css
:root[data-theme="dark"] {
  --bg: #0E1116;
  --surface: #161A21;
  --surface-2: #1E232C;
  --surface-sunken: #0A0C10;
  --border: #2A303B;
  --border-strong: #3A4250;
  --text: #E8EBF1;
  --text-secondary: #A3ABB9;
  --text-tertiary: #949DAC;   /* 6.38:1 on surface, 4.98:1 on the tints */
  --accent: #4A67F0;           /* fills: white text on it = 4.68:1  */
  --accent-text: #7894FF;      /* links / labels: 6.2:1 on surface, 4.9:1 on accent-soft */
  --accent-hover: #3D5CE8;    /* white on it = 5.4:1 */
  --accent-soft: rgba(110,139,255,.16);
  --accent-contrast: #FFFFFF;
  --success: #3CC37D;  --success-soft: rgba(60,195,125,.14);
  --warning: #E0A23A;  --warning-soft: rgba(224,162,58,.14);
  --danger:  #FF6B66;  --danger-soft:  rgba(255,107,102,.14);
  --code-bg: #0A0C10;  --code-text: #E7E9EE;  --code-border: #2A303B;
  --shadow-sm: 0 1px 2px rgba(0,0,0,.4);
  --shadow-md: 0 6px 20px rgba(0,0,0,.45);
  --shadow-lg: 0 20px 48px rgba(0,0,0,.6);
  color-scheme: dark;
}
```

**Contrast.** Every dark text colour clears WCAG AA (4.5:1) on `--surface`.
Measured on `#161A21`:

| Colour | Contrast |
| --- | --- |
| `--text` | 14.6 |
| `--text-secondary` | 7.6 |
| `--text-tertiary` | 6.4 |
| `--accent-text` | 6.2 (4.9 on `--accent-soft`) |
| `--success` | 7.7 |
| `--warning` | 7.8 |
| `--danger` | 6.3 |

> **Why `#7894FF`, not `#6E8BFF`.** The first draft's `#6E8BFF` passed on
> `--surface` but measured 4.47:1 on the `--accent-soft` tint behind the
> active nav item and accent pills, just under AA. The E2E accessibility scan
> caught it; `#7894FF` clears both.

> **Why `--accent-text` is new.** The mockup uses one `--accent` for both
> filled buttons and blue text. On a dark surface, no single blue is dark
> enough to carry white text and light enough to read as text. Wherever the
> mockup's CSS uses `color: var(--accent)`, use `--accent-text`. Wherever it
> uses `background: var(--accent)`, keep `--accent`. In light they are the
> same colour, so the light theme is unchanged.

> **Why the greys moved off the mockup's.** The mockup's `--text-tertiary`
> `#8991A1` measured 3.2:1 on white and 2.7:1 on `--accent-soft`, below AA for
> small text, and that colour carries the hints that say what a control does.
> AA is measured on every surface a colour is allowed to sit on, not only on
> `--surface`: `#6B7484` would clear white at 4.7:1 and still fail the tints
> at 4.0:1. Light is therefore `--text-secondary` `#525A68` (6.95:1 white,
> 5.89:1 worst tint) and `--text-tertiary` `#626A78` (5.45:1, 4.62:1), and
> dark's tertiary moves `#8A93A3` → `#949DAC` (4.40:1 → 4.98:1 on the tints).
> The two levels sit closer together than the mockup's did; hierarchy is
> carried by size and weight first, grey level second.

> **Why the status colours moved too.** The greys above were measured on every
> surface they sit on; the status colours were not, and they sit on their own
> soft tints everywhere a pill, a role chip, a verdict or a pod note appears.
> The mockup's three measured 3.63:1, 3.84:1 and 3.91:1 there, all below AA
> for the 10.5–12px they are usually set in. Light becomes `--success`
> `#177A46` (4.76:1 on its tint, 5.40:1 on white), `--warning` `#985D00`
> (4.78:1, 5.40:1) and `--danger` `#C4302F` (4.62:1, 5.49:1). Dark's three
> already read as text and do not move.

> **Why `--status-contrast` is new.** The mockup writes `color: #fff` on a
> `--success` or `--danger` fill — the toast and the push step's mark. That
> holds while the fill is dark, which it is in light; dark's success is
> `#3CC37D` and carried white at 2.26:1. `--status-contrast` is white in light
> and `#0E1116` in dark, which reads at 8.4:1 and 6.8:1. It is the same
> argument as `--accent-text`, the other way up: there no one blue could be
> both fill and text, here no one foreground can sit on a fill that changes
> lightness with the theme.

> **Why the light scan was switched back on.** `e2e/tests/shell.spec.ts`
> excused light from axe's `color-contrast` rule, citing the mockup's
> `--text-tertiary` at 3.2:1. §B2.2 moved that grey off the mockup's and the
> excuse stayed, so the only check that would have caught the three status
> colours was off for the one theme that failed. Both themes are scanned in
> full now.

### B2.3 Fonts

```html
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
```

- **Self-host these in production.** Use `@fontsource/ibm-plex-sans` and
  `@fontsource/ibm-plex-mono` so the CSP stays strict and there's no
  third-party call.
- **Inter isn't needed.** The mockup loads it only for its dark theme.

### B2.4 Base

| Property | Value |
| --- | --- |
| `body` | `font-size:13.5px; line-height:1.45; -webkit-font-smoothing:antialiased; background:var(--bg); color:var(--text)` |
| Box sizing | `*{box-sizing:border-box}` |
| Focus ring | `:focus-visible{outline:2px solid var(--accent); outline-offset:2px; border-radius:4px}` |
| Scrollbars | 8px; thumb `var(--border-strong)`, radius 8px; transparent track |
| Reduced motion | all animations and transitions reduced to ~0 under `prefers-reduced-motion:reduce` |
| Utilities | `.dim` = tertiary text; `.mono` = mono 11.5px; `.num` = mono + tabular numbers |

### B2.5 Type scale

| Use | Size / weight / tracking |
| --- | --- |
| Page title (`.page-header h1`) | 22px / 700 / -0.4px |
| Business-object hero title | 26px / 700 / -0.4px |
| Component page title (`.jr-title h1`) | 17px / 700 / -0.3px |
| HDL Library module title | 17px / 800 / -0.3px |
| Panel / modal title (`h2`) | 15.5px / 700 / -0.2px |
| Step title (`.jr-head h2`) | 16px / 700 / -0.2px |
| Card title | 14–14.5px / 700 |
| Body | 13–13.5px / 400–500 |
| Secondary text, page intro | 12.5px / 400, `--text-secondary` |
| Meta, hints | 11–12px, `--text-tertiary` |
| Eyebrow labels (table headers, nav groups, stat titles) | 10.5–11px / 600, UPPERCASE, +0.5–0.6px |
| Stat value | 28px / 700 / -0.6px, **mono**, tabular numbers |
| Buttons | 12.5px / 600 (small: 11.5px) |

### B2.6 Spacing, radii, motion

| | Values |
| --- | --- |
| Page gutter | `.shell` padding 14px; gap 14px between sidebar, top bar and content |
| Card padding | 22px (`.panel-pad`); panel header 18px 22px; table cell 11px 22px |
| Gaps | 8 / 10 / 12 / 14 / 16 / 22px |
| Radii | 6–7px (chips, badges) · 8px (`sm`, buttons) · 9px (inputs, nav items) · 12px (`md`, cards) · 18px (`lg`, panels, modals, sidebar, top bar) · 999px (pills, toasts) |
| Page enter | `pagein` 0.25s `cubic-bezier(.2,.8,.2,1)`: fade + 6px rise |
| Hover / press | 0.15s background/border; buttons press 1px down |
| Modal | overlay fade 0.2s; box scales .96 → 1 |
| Sidebar collapse | 0.18s width/opacity |

## B3. App shell

```
┌──────────────────────────────────────────────────────────┐ ┌──────────────┐
│ Top bar (56px): breadcrumb ········ role chip 🌙 ⟲ ☰      │ │ C  Charlie   │
├──────────────────────────────────────────────────────────┤ │ HDL VALIDA…  │
│                                                          │ │ Overview     │
│ Content (scrolls)                                        │ │ WORKSPACE    │
│                                                          │ │  Workspaces  │
│                                                          │ │  Run history │
│                                                          │ │  Audit       │
│                                                          │ │  Logs        │
│                                                          │ │ LIBRARIES …  │
│                                                          │ │ ADMIN…       │
│                                                          │ │ ──────────── │
│                                                          │ │ (A) admin    │
└──────────────────────────────────────────────────────────┘ └──────────────┘
```

- **Shell.** Flex row, full height, padding 14px, gap 14px, background `--bg`.
- **Sidebar.** On the **right**: it comes first in the DOM with `order:2`.
  - 236px wide; `--surface`; 1px `--border`; radius 18px; `--shadow-sm`;
    padding 16px 10px.
  - Collapses to 0 width via the ☰ button (0.18s).
  - **Brand.** A 34px square with radius 10px, gradient
    `135deg, --accent → #16277A`, white bold "C", shadow
    `0 4px 14px rgba(41,82,227,.35)`. Beside it, "Charlie" (16px/700) and
    "HDL VALIDATION CONSOLE" (10.5px/500, uppercase, +0.5px, tertiary).
  - **Nav group label.** 10.5px/600, uppercase, +0.6px, tertiary; margin
    6px 10px 8px.
  - **Nav item.** padding 8px 10px; radius 9px; 13px/500; `--text-secondary`;
    18px icon column.
    - Hover: `--surface-2`.
    - Active: `--accent-soft` background, `--accent-text` colour, weight 600,
      and a 3×16px accent bar on the **right edge**.
  - **Footer.** 1px top border.
    - Account card: `--surface-2`, radius 11px. Avatar is 30px round, gradient
      `--accent → #6C3FD1`, white initial. Beside it the name (12.5px/600) and
      role (11px, tertiary).
    - Under the card, "SIGNED IN AS" with an account switcher select. The
      switcher is **demo only**; replace it with sign-out in production.
- **Top bar.** 56px; `--surface`; 1px border; radius 18px; padding 0 18px.
  - Left: breadcrumb, 12.5px tertiary, with ⌂ first, `›` separators and the
    last item in bold `--text`.
  - Right, gap 10px:
    - role chip: pill; admin uses warning-soft/warning, others accent-soft/accent;
    - theme toggle, a 32px icon button;
    - the ⟲ reseed button: **demo only; remove in production**;
    - the ☰ sidebar toggle.
- **Content.** Scrolls vertically, with 24px bottom padding. The
  workspace/component page is the exception: it fills the viewport, has 0
  bottom padding and its panes scroll internally.
- **Navigation order and roles** (from `web/js/pages/index.js`):

| Group | Label | Icon | Route | Roles |
| --- | --- | --- | --- | --- |
| — | Dashboard | ▦ | `/dashboard` | customer (only page they see) |
| — | Overview | ▦ | `/overview` | admin |
| Workspace | Workspaces (analyst: "My workspaces") | ▣ | `/workspaces`, `/workspaces/:id` | admin, analyst |
| Workspace | Run history | ◷ | `/runs` | admin, analyst |
| Workspace | Audit | ☁ | `/audit` (mockup: `#/cloudUpload`) | admin, analyst |
| Workspace | Logs | ≡ | `/logs`, `/logs/:uploadId` | admin, analyst |
| Libraries | Rule library | ⚙ | `/rules` | admin, analyst |
| Libraries | Report Library | ▤ | `/reports` | admin, analyst |
| Libraries | HDL Library | ▤ | `/hdl-library` | admin |
| Administration | Pods | ◫ | `/pods` | admin, analyst (load reference data only) |
| Administration | Users | ▪ | `/users` | admin |
| Administration | AI assistant | ✦ | `/ai` | admin |

**Responsive.**
- **≤1100px:** the workspace grid stacks, the tree panel takes full width
  (max 260px tall), and stat grids become 2 columns.
- **≤760px:** the shell stacks with 10px padding and the sidebar moves to the
  top as a wrapping row. Nav group labels are hidden, forms go to 1 column,
  and panel and page headers stack.
- The customer dashboard uses **container queries**, so it re-flows when the
  sidebar collapses as well as when the window resizes.

## B4. Components

These are all light-theme values. The dark theme uses the same values with
§B2.2 colours.

### Buttons

| Variant | Spec |
| --- | --- |
| `.btn` | height 34px; padding 0 15px; radius 8px; 12.5px/600; `--surface` bg; 1px `--border-strong`; `--shadow-sm`; hover `--surface-2`; active translateY(1px); disabled opacity .45 |
| `.btn-primary` | `--accent` bg, white text, no border, shadow `0 3px 12px rgba(41,82,227,.32)`; hover `--accent-hover` |
| `.btn-tint` | `--accent-soft` bg, `--accent-text` text, no border or shadow; hover fills `--accent` with white text. Used for repeated quiet actions ("+ Add Template File") |
| `.btn-ghost` | transparent, `--border`, no shadow |
| `.btn-danger` | danger text, danger-soft border; hover danger-soft bg |
| `.btn-sm` | height 28px; padding 0 11px; 11.5px |
| `.icon-btn` | 32×32px, radius 9px, 15px glyph, secondary colour; hover `--surface-2` |

**Blocked actions** stay visible but **disabled**, with a `title` tooltip that
says why ("Validate a component of Worker first").

### Chips, pills, badges

| | Spec |
| --- | --- |
| `.pill` | radius 999px; padding 3px 10px; 11px/600; variants success / warning / danger / accent use `*-soft` bg with the solid colour as text; optional 6px `.pill-dot` |
| `.badge` | radius 6px; padding 3px 9px; 10.5px/600, uppercase, +0.3px; `--surface-2` |
| `.pod-chip` | radius 7px; padding 3px 10px; **mono** 11px/600; `--surface-2` (e.g. `ACME-UAT`) |
| `.user-chip` | pill with an 18px initial dot (admin dot = accent) |
| `.role-chip` | pill, 11.5px/600, padding 5px 11px |

Status is **never colour alone**: always a dot or icon plus a word (Passed,
Failed, In progress, Succeeded, Uploaded, Not yet).

### Panels and cards

- **`.panel`.** `--surface`; 1px `--border`; radius 18px; `--shadow-sm`;
  margin-bottom 14px.
  - `.panel-header`: padding 18px 22px, bottom border, h2 15.5px/700, p 12px
    secondary.
  - `.panel-pad`: 22px.
- **`.stat-card`.** Radius 12px; padding 16px 18px; a **3px accent strip** on
  top; title eyebrow; value 28px mono.
- **`.empty-note`.** Centred, padding 40px 22px, 12.5px tertiary, with an
  optional button 14px below.

### Tables

- **Wrapper.** `.table-wrap` scrolls horizontally. The table is full width,
  with a minimum of 560px.
- **Cells.** Padding 11px 22px; 1px bottom border; nowrap, except the first
  two columns.
- **Header row.** 10.5px/600, uppercase, +0.5px, tertiary, `--surface-2`
  background, **sticky**.
- **Rows.** Hover shows `--surface-2`.
- **Footer (`.table-foot`).** "Rows per page 10 / 25 / 50" on the left and
  "1–4 of 4" on the right.

### Form controls

- **Inputs, selects, textareas.** Padding 9px 11px; radius 9px; 1px
  `--border-strong`; 13px. Focus: 2px accent outline plus accent border.
- **Labels.** 11.5px/600 secondary; hints 11px tertiary. `.form-grid` has 2
  columns with a 14px gap.
- **`.checkbox`.** 17px, radius 5px, 1.5px border. When checked: accent fill
  with a white ✓. When indeterminate: accent-soft with an accent –.
- **`.switch`.** 40×22px track, 18px white knob; on = `--success`, off =
  `--border-strong`.
- **`.segmented`.** `--surface-2` track, radius 10px, padding 3px. The active
  segment is `--surface` with `--shadow-sm`.

### Modal (dialog)

- **Overlay.** `rgba(10,12,18,.35)` with `backdrop-filter:blur(6px)`, z-index
  50, padding 16px.
- **Box.** Radius 18px; `--shadow-lg`; max-height 85vh. Widths:

  | Size | Width | Height |
  | --- | --- | --- |
  | default | `min(760px,100%)` | up to 85vh |
  | `large` (Push to cloud) | `min(1040px,100%)` | up to 92vh |
  | `wide` (report-mapping editor) | `min(1200px,100%)` | 94vh |

- **Head.** Padding 18px 22px, h2 15.5px/700, ✕ icon button.
- **Body.** Padding 22px; scrolls.
- **Footer.** Padding 14px 22px, `--surface-2`, top border, right-aligned,
  gap 10px.
- **Footer button order** is the same in every dialog:
  1. a secondary action **on the left** (`.foot-left`, `margin-right:auto`),
     e.g. "Download HDL file" or "Open Audit";
  2. then **Cancel** / **Close**;
  3. then the **primary** action last, on the right.
- **Intro line.** `.pick-intro`, 12px secondary, a single short sentence.

### Toast

- **Shape.** Fixed, centred at the top (22px), pill-shaped; padding 11px 20px;
  12.5px/600.
- **Colours.** Default is inverted (`--text` background, `--bg` text). There
  are success and error variants in white text. Max width
  `min(560px,90vw)`.
- **Motion.** Slides down 14px and fades in 0.25s.
- **Wording.** The toast repeats the verb of the button that caused it:
  "Generated Worker.dat", "Downloaded PersonName_template.dat".

### Code block

- **Styling.** Mono 12px, line-height 1.65; `--code-bg`, `--code-text` and
  `--code-border`; radius 11px; padding 16px; inset shadow.
- **Syntax colours.**

  | Class | Colour |
  | --- | --- |
  | `kw` | `#6C8CFF` |
  | `ok` | `#39C787` |
  | `bad` | `#FF6C63` |
  | `dim2` | `#6B7385` |

### HDL structure tree (workspace left pane)

- **Panel.** 250px wide; padding 16px; radius 18px.
- **Collapsing.** It collapses to a 44px rail with a vertical "HDL STRUCTURE"
  label.
- **Header.** The workspace name, then a dashed pod box (`ACME-UAT · UAT`),
  then "‹ All workspaces".
- **Section eyebrow.** "HDL STRUCTURE", with an "edit" link.
- **`.tree-node`.** Padding 6px 7px, radius 7px, 12.5px.
  - Hover: `--surface-2`.
  - Active: **filled `--accent`**, white, weight 600.
- **Nesting.** Each level is indented 15px with a 1px left border.
- **Row content.** Carets 11px; a business object shows a mono count chip
  (`0/6`); a component shows a warning-coloured `*` when mandatory, and a
  progress ring glyph.

### Business-object screen (click a BO)

- **Hero.** Padding 22px 26px, a kicker, h1 26px, then a facts row (12.5px,
  bold numbers).
- **Cards.** A grid of `auto-fit, minmax(230px,1fr)` with a 14px gap.
  - Each `.bo-card`: padding 20px, radius 18px.
  - Hover: `--border-strong` + `--shadow-md`.
  - Featured card: accent border and a 3px accent-soft ring.
  - Icon: a 40px square with radius 12px, in the variants
    `is-accent` / `is-green` / `is-blue`.
  - An optional action sits in the top-right corner of the card, e.g.
    "Download HDL file".
- **The three cards, in order:**
  1. **Upload Customer Data**
  2. **Create DAT file** (featured; button "Generate HDL")
  3. **Push to cloud** (button "Start upload": the push begins on the card)
- **Upload to Cloud**, in place under the cards: the .dat waiting to go, the
  live step list, what the load kept, and the earlier pushes. The last step
  of a component's journey hands over to it ("Open Upload to Cloud").
- **Components list.** Grid columns `1fr 190px 110px 14px`; padding 12px 22px,
  plus 20px indent per depth level; each row ends in a chevron.

### Component page: stepper and step panel (compact)

**Header panel.** Padding 10px 16px 12px; margin-bottom 8px. The title row
has the component name (17px/700) and then the path "Core HR › Worker"
(12px, tertiary) on **one line**. There are **no header buttons**: Past runs
and Run validation were removed.

**Stepper.** The circles are joined by lines that fill the width.

| Part | Spec |
| --- | --- |
| Dot | 26px, 11px/700 number, 2px `--border-strong` ring |
| Label | 10.5px/600 tertiary, 4px under the dot |
| Line | 2px `--border`, 12px from the top; `done` = accent |

| Dot state | Look |
| --- | --- |
| done | accent-soft fill, accent ring and number |
| current | filled accent, white number |
| next | accent ring + 3px accent-soft glow |
| optional | dashed ring |

**Steps.** There are 8, in this order. Only Customer Data, Keys and Transform
are required before Validate.

| # | Stepper label | Full name | Required |
| --- | --- | --- | --- |
| 1 | Customer Data | Customer Data upload | yes |
| 2 | Attributes | Attributes | |
| 3 | Keys | Source key mapping | yes |
| 4 | Transform | Transformation Excel | yes |
| 5 | Report map | Report mapping | optional |
| 6 | Rules | Rules | optional |
| 7 | Validate | Validate | |
| 8 | Review | Review .dat | |

Deviation from the mockup: it had 9 steps, Oracle data (step 5) before Report
mapping (step 6). Both fetch something the pod holds, neither is built, and
Oracle data was skipped on every component but Assignment - so the stepper
carried a step that said "nothing to do here" to almost everyone, and two
steps in a row that were one dead button each. They are one step now: Report
mapping holds the delta report and the column mapping as a row each, and the
delta row is drawn only for Assignment. With it went the `skipped` state and
its dashed "–" dot: no step reaches that state any longer.

Step behaviour:
- Uploading Customer Data for a business object marks step 1 done for
  **every** component in it and moves them to step 2.
- A first visit opens a component on its first unfinished step.

**Step panel.** It fills the rest of the height and scrolls inside.

| Part | Spec |
| --- | --- |
| Head | padding 12px 16px 10px; h2 16px/700; one-line "why" (12.5px secondary); a status pill + note on the right |
| Body | padding 14px 16px; inner panel headers 10px 16px; table cells 7px 16px; table header 8px 16px |
| Foot | padding 8px 16px; "← Back" left, "Next: <step> →" right |

### Push to cloud dialog (large)

- **"Ready to push" list.** Only shown when a DAT file is waiting.
- **Live status panel.** `--surface-2`, radius 18px, padding 16px, with a
  vertical step list:
  - each step has a 24px round mark;
  - done: the mark is filled `--success`, and a 2px connector line below it
    turns success;
  - running: the mark is an accent ring spinning at 0.9s;
  - failed: the mark is filled `--danger`;
  - each step has a mono timestamp on the right;
  - a pulsing 7px "Live" dot shows while the upload runs.
- **No API call log in this dialog.** It lives on the Logs page.
- **Footer.** "Open Audit" (left), then "Close", then **"Start upload"**
  (primary). The primary button reads "Uploading…" and is disabled while an
  upload runs. It is also disabled, with a tooltip, when there's no pod or
  nothing is validated.

### Other feature components

Use the class names below to find each one's exact CSS in
`mockup/web/css/components.css`.

| Feature | Classes |
| --- | --- |
| HDL Library catalog | `.catalog-module-section*` (module title 17px/800, body with a 3px left rule), `.catalog-bo-panel`, `.catalog-grid` (`auto-fill, minmax(240px,1fr)`), `.catalog-card` (dashed until a template is loaded), `.catalog-subrow*` (nested components, 2px left rule), `.template-dot`, `.drag-handle` |
| Report Library | `.rl-*` category tabs, type column |
| Report mapping | `.rm-*`, React Flow theme variables |
| Customer Data dialog | `.excel-strip` (dashed accent-soft box), `.excel-current`, `.excel-sheets` |
| Create DAT file | `.bundle-*`, `.bundle-intro` (intro with "Download HDL file" top-right) |
| Audit | `.cloud-toolbar`, `.audit-*` |
| Logs | `.log-*` (method chip per GET/POST, status coloured by 2xx / 4xx+, "Errors only" toggle with count) |
| Customer dashboard | `.dash-*` (container-query grid, pod cards as filters, range chips, single-series chart with tooltip + table view) |
| Pods | `.pod-*` |
| Rules / SQL assistant | `.cond-*`, `.assist*` (AI assist / SQL lint block), bind variables `.bind-*`, the brace menu `.sql-menu-*` |
| Wizards | `.wizard-steps` (5px bars, active = accent) |

## B5. Words used in the UI

Use these exact labels everywhere, and keep each action's name the same from
button to toast.

| Use | Not |
| --- | --- |
| Customer Data (upload, workbook, step) | Bulk Excel, bulk upload |
| Upload Customer Data | Upload Excel workbook |
| Create DAT file | Bulk .dat for cloud upload |
| Generate HDL | Queue |
| Download HDL file | Download .dat file |
| Push to cloud | Cloud queue |
| Open Upload to Cloud (the journey's last step, which goes to the panel) | |
| Start upload / Uploading… (on the card, and what the panel shows) | |
| Audit | Upload audit, Cloud upload |
| Logs | API log |
| + Add BO · + Add Component · + Add Template File | +BO, +Component |
| Review (step 8, stepper label) | .dat |

Page intros are **one short sentence**. For example:

- Logs: "Every call made to your pods' instances."
- Audit: "Every push to a pod, and how it went."
- HDL Library: "Modules, business objects and components, with their template
  .dat files."
- Report Library: "BI Publisher reports, shared by every pod."
- Rule library: "Checks that run before data loads. Tested and approved
  before use."

## B6. How to know the clone is exact

1. **Token file first.** `packages/ui/tokens.css` holds §B2.1 and §B2.2
   verbatim. No component may use a raw hex value; only tokens (plus the few
   fixed values listed in §B4, such as gradient end colours and syntax
   colours).
2. **Build each component in §B4** in Storybook (or Ladle), in both themes,
   next to a screenshot of the mockup.
3. **Visual regression.** A Playwright suite opens every page and dialog of
   the running mockup (`python run.py`, light theme, 1536×674 and 1280×800)
   and the same route in the new app. It compares screenshots with at most
   0.1% pixel difference, after masking dynamic text such as times and IDs.
   Dark mode is checked against its own approved baselines.
4. **Accessibility.** axe finds no serious issues in either theme; keyboard
   focus is visible everywhere; every dialog traps focus and returns it.
5. **Sign-off.** A side-by-side review of mockup and app, page by page, before
   Phase 2 ends.
