# 0002. Authentication, sessions and CSRF

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

The mockup has no auth: the user is an `X-Charlie-User` header. Production
needs SSO (plan §6), and the IdP (Entra ID or Okta) is still open question 2.
Local development needs to sign in as the seeded admin, analyst and customer
without an IdP.

## Decision

- **Two modes**, set by `AUTH_MODE`:
  - `oidc`: authorization code with PKCE through Authlib, against any
    standards-compliant issuer (`OIDC_ISSUER`), so the IdP choice does not
    change code;
  - `dev`: pick a seeded account. **Refused at startup** unless `ENV` is
    `local` or `test`.
- **No self-registration.** An administrator provisions a user by email. On
  the first SSO sign-in, the IdP `sub` is linked to that user, but only when
  the IdP says the email is verified. After that, the user is matched by `sub`
  alone.
- **Server-side sessions.** The cookie `charlie_session` holds a random token.
  - The `auth_sessions` table stores only the token's SHA-256, so a database
    leak does not yield live sessions.
  - Cookies are `HttpOnly`, `Secure` outside local, `SameSite=Lax`, with a
    12-hour TTL.
  - Deactivating a user ends their sessions at the next request.
  - Starlette's signed cookie (`charlie_oidc`) is used only to hold OIDC
    state for the 10 minutes of a login round trip.
- **CSRF: synchronizer token.** Each session has its own random CSRF token,
  returned by `GET /api/me`.
  - Every `POST`/`PUT`/`PATCH`/`DELETE` on an authenticated route must send
    it as `X-CSRF-Token`.
  - Dev login is pre-session: it accepts only a JSON body, which a
    cross-site form cannot send.
- **Authorisation** is a FastAPI dependency: `require_roles(Role.admin, …)`.
  The UI hides what the API refuses; it never decides access itself.

## Consequences

- Revoking a session is a row delete. "Sign out everywhere" is one query.
- Every API request does one indexed session lookup. That is acceptable at
  this scale; it can be cached in Redis later if needed.
- The web app and the API must share an origin (the Vite proxy in dev, nginx
  in production) for the cookie to stay first-party.
