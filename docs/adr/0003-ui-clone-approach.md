# 0003. Rebuilding the mockup's UI

- **Status:** Accepted
- **Date:** 2026-09-27

## Context

Part B of the plan requires a pixel-for-pixel clone of the mockup's **light**
theme, with dark mode changing colours only. The mockup's styling is plain CSS
with class names (`.btn-primary`, `.panel-header`, `.nav-item.active`…).

## Decision

- **Port the CSS, keep the class names.** `packages/ui/src/styles/` holds:
  - `tokens.css`: §B2.1 and §B2.2 verbatim;
  - `base.css`, `layout.css` (light section only) and `components.css`,
    copied from the mockup.
- React components in `@charlie/ui` are **thin typed wrappers** that emit
  those classes. There is no CSS-in-JS and no utility framework, so a
  side-by-side diff against `mockup/web/css/` stays readable.
- Wherever the mockup's CSS says `color: var(--accent)`, the port says
  `var(--accent-text)` (§B2.2). Fills keep `--accent`.
- **Theme:** `data-theme` on `<html>`, set from the user's server-side
  preference. With no preference, the CSS follows `prefers-color-scheme`.
- Feature CSS (tree, bundle, audit, logs…) is ported **with its feature**,
  not up front.
- **No inline styles** anywhere, so the CSP can forbid `unsafe-inline`.
- **Fonts are self-hosted** via `@fontsource`.

## Consequences

- A deliberate deviation: `.btn:disabled` does **not** set
  `pointer-events: none` as the mockup did, because §B4 requires a blocked
  button to show its reason as a tooltip, and a tooltip needs pointer events.
- The visual-regression suite (§B6.3) can compare class-for-class with the
  mockup. It is still to be built; it needs the pages to exist first.

## Update, 2026-09-30

- The class-for-class comparison exists as a unit test,
  `apps/web/src/app/mockupParity.test.ts`. For every class the app uses, each
  rule in the mockup's light stylesheets must be in the port with the same
  values. It runs with `pnpm test`, so it gates promotion.
- Deliberate deviations live in that test's `DEVIATIONS` list, each with its
  reason. The `.btn:disabled` one above is there too.
- It found what review had not: the mockup's late overrides (the workspace
  grid's 10px gap and zero bottom padding, the stepper's phone layout) were
  never ported.
- Screenshot comparison against the running mockup (§B6.3 as written) is
  **not** built. The two can no longer match pixel for pixel: the app has the
  Mythics logo, Sign out, and real data. Comparing rules is what stays true.
