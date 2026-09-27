# 0004. Branches and promotion to prod

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

The team wants two long-lived branches: `dev`, where work lands, and `prod`,
which only ever holds code that passed the full test suite. Plan §8.3 assumed
a single protected `main`.

## Decision

- **`dev`** is the integration branch. Feature branches (`feat/<area>-<thing>`,
  `fix/<issue>`) merge into it through pull requests. `ci.yml` runs on each PR.
- **`prod`** is written by one thing only: the `Promote dev to prod` workflow
  (`.github/workflows/promote.yml`). On every push to `dev` it runs:
  1. **checks**, all of `ci.yml`: lint, types, unit tests, API tests on
     PostgreSQL, migrations up and down, build, dependency audits and an image
     scan;
  2. **e2e**: the real Compose stack (nginx, API, PostgreSQL), driven by
     Playwright across three viewports. It covers:
     - sign-in and sign-out, role navigation and redirects;
     - CSRF and anonymous refusal;
     - every page in light and dark, with an axe accessibility scan;
     - console errors, including CSP violations.

  If both pass, `prod` is **fast-forwarded** to the exact commit that was
  tested. `prod` is never force-pushed. If it has commits `dev` lacks, the
  promotion stops and asks for `prod` to be merged into `dev` first.
- The promote job runs in the `production` environment. Adding required
  reviewers there turns "tests passed" into "tests passed **and** someone
  approved" with no workflow change.
- `main` keeps the original import. It isn't part of the flow.

## Consequences

- What is on `prod` was tested as that exact commit: the same tree, not a
  re-merge.
- Pushes made with the workflow's `GITHUB_TOKEN` do not trigger other
  workflows. A future deploy-on-`prod` workflow must be started from
  `promote.yml` (`workflow_call`) or use a GitHub App token.
- `prod` should be protected (Settings → Branches), so that only GitHub
  Actions can push to it.
