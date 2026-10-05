# Threat model

Written in Phase 6 (plan §6: "a threat model before the first customer pod is
connected"). It records what is protected, from whom, and how; the last
section is what is still open.

## What is worth protecting

| Asset | Where | Why it matters |
| --- | --- | --- |
| Customer Data workbooks and `.dat` files | server disk (`files` volume) | Personal data of the customers' employees |
| Pod service-account passwords | `pod_secrets`, AES-GCM (ADR 0007) | Write access to customers' Oracle HCM |
| Staged rows, reference data, runs | local PostgreSQL `charlie` | Personal data and customers' setup |
| Users, roles, sessions | local PostgreSQL (`charlie_identity`, `auth_sessions`) | Who may do what |
| Audit trail | `audit_events` (append-only) | Evidence of who did what |

## Trust boundaries and controls

| Boundary | Threat | Control |
| --- | --- | --- |
| Browser → API | Stolen session, CSRF, XSS | Opaque session tokens (hashed at rest), `HttpOnly`/`Secure`/`SameSite=Lax` cookies, CSRF token on every change, strict CSP without inline script, HSTS |
| Sign-in | Password guessing | SSO/Clerk; dev login refused outside local/test; **10 attempts per address per 5 min** (429) |
| Roles | Analyst or customer reaching beyond their scope | Every handler checks role and scope on the server; queries are scoped (workspaces, pods, uploads); tests per role; 404 rather than 403 where existence would leak |
| Rule SQL | Reading or changing data beyond the run | `sqlglot` single-SELECT check, a SELECT-only role on a per-run schema, read-only transaction, statement timeout, row cap (Phase 3) |
| AI assistant | Prompt injection, cost | Drafts only (approval required), SQL verified against the schema, per-user hourly limit, every prompt audited |
| Workbook upload | Zip bombs, XML attacks | Size and zip-ratio limits, defusedxml, shapes stored not cell values |
| API → Oracle pods | Credentials sent to the wrong place (SSRF, DNS rebinding, redirects) | HTTPS only; connections pinned to addresses checked at connect time (NAT64 unwrapped); no redirects; no proxy from the environment; 5 MB answer cap |
| API → BI Publisher | Hostile XML answers | defusedxml; faults reduced to a sentence; passwords scrubbed from errors |
| Pushes | Loading a file twice; loading stale data | Submission never retried; each step saved before the next; the file must be current when sent; feature flags (`HDL_PUSH_ENABLED`, `HDL_PUSH_TO_PRODUCTION`) |
| Data at rest | Stolen disk or backup | Pod passwords encrypted with a key kept out of backups; host disk encryption (ADR 0006) |
| Exports | Formula injection in Excel | Cells starting `= + - @` are prefixed; exports audited |
| Supply chain | Vulnerable dependencies and images | `pip-audit`, `pnpm audit`, Trivy on every release; Dependabot weekly |
| Operations | Silent failure | `monitor.sh` alerts (API, worker, backups, disk); nightly backups with a restore drill on every release |

## Open

- **Penetration test** by an outside party before go-live (plan §6), and
  closing or accepting its findings.
- **SIEM export**: the audit trail exports as CSV today; a push to the
  organisation's SIEM needs its endpoint.
- **Workbook retention and purge**: the retention period is an open
  question (plan §12.4); a purge job follows once it is decided.
- **Encryption at rest for files** relies on the host's disk encryption;
  confirm it is enabled on the AI server.
