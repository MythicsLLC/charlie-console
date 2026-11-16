// @vitest-environment node
/* The design tokens, measured (PRODUCTION_PLAN.md §B2.2).
 *
 * The plan's rule is that a text colour clears WCAG AA on *every* surface it
 * is allowed to sit on, not only on `--surface`. Two things used to enforce
 * that, and neither reached here: the axe sweep in `e2e/tests/shell.spec.ts`
 * needs a running stack, and it had light's `color-contrast` rule switched
 * off for a reason that stopped being true - which is how the three status
 * colours sat below AA on their own soft tints for as long as they did.
 *
 * This is the same measurement with no stack and no browser: arithmetic on
 * the hex values in `tokens.css`. It cannot see the cascade, so it checks
 * the pairings the plan names rather than the ones a page happens to draw;
 * the axe sweep still does that.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CSS = readFileSync(ROOT + 'packages/ui/src/styles/tokens.css', 'utf8');

/** The declarations of one `{ ... }` block, by token name. */
function block(from: string): Record<string, string> {
  const start = CSS.indexOf(from);
  expect(start, `tokens.css has no ${from}`).toBeGreaterThan(-1);
  const open = CSS.indexOf('{', start);
  const close = CSS.indexOf('}', open);
  const out: Record<string, string> = {};
  for (const m of CSS.slice(open, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const LIGHT = block(':root {');
const DARK = block(":root[data-theme='dark']");
const DARK_OS = block(":root:not([data-theme='light'])");

type Rgb = [number, number, number];

function rgbOf(value: string, table: Record<string, string>, depth = 0): Rgb | null {
  const v = value.trim();
  if (depth > 6) return null;
  const token = v.match(/^var\(\s*(--[\w-]+)\s*\)$/);
  if (token) return table[token[1]!] ? rgbOf(table[token[1]!]!, table, depth + 1) : null;
  const hex = v.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  return null; // rgba(): it sits on whatever is under it, which this cannot see
}

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** WCAG 2.1 contrast, to two decimals so a failure prints the real number. */
function contrast(a: string, b: string, table: Record<string, string>): number {
  const [x, y] = [rgbOf(a, table), rgbOf(b, table)];
  expect(x, `${a} is not a colour this can measure`).not.toBeNull();
  expect(y, `${b} is not a colour this can measure`).not.toBeNull();
  const [hi, lo] = [luminance(x!), luminance(y!)].sort((p, q) => q - p);
  return Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100;
}

/* The surfaces a light colour may sit on. Dark's tints are rgba() over the
 * surface, so they cannot be measured from the token table alone and the axe
 * sweep is what covers them; dark's opaque surfaces are listed here. */
const LIGHT_SURFACES = ['--surface', '--surface-2', '--bg'];
const DARK_SURFACES = ['--surface', '--surface-2', '--bg'];

describe('the design tokens', () => {
  it('keeps the two dark blocks identical', () => {
    // tokens.css says so at the top. Nothing checked it, and a token added to
    // one block and not the other is a theme that is right only when the OS
    // agrees with the person.
    expect(DARK_OS).toEqual(DARK);
  });

  it('reads body text on every surface it is allowed on', () => {
    const findings: string[] = [];
    for (const [theme, table, surfaces] of [
      ['light', LIGHT, LIGHT_SURFACES],
      ['dark', DARK, DARK_SURFACES],
    ] as const)
      for (const text of ['--text', '--text-secondary', '--text-tertiary'])
        for (const surface of surfaces) {
          const r = contrast(`var(${text})`, `var(${surface})`, table);
          if (r < 4.5) findings.push(`${theme}: ${text} on ${surface} is ${r}:1`);
        }
    expect(findings).toEqual([]);
  });

  it('reads a status colour on its own soft tint, which is where it mostly sits', () => {
    // A pill, a role chip, a verdict, a pod note: every one of them is the
    // status colour as text on the matching soft tint, at 10.5-14px. Light's
    // three measured 3.63, 3.84 and 3.91 before §B2.2 was applied to them.
    const findings: string[] = [];
    for (const status of ['success', 'warning', 'danger']) {
      const r = contrast(`var(--${status})`, `var(--${status}-soft)`, LIGHT);
      if (r < 4.5) findings.push(`light: --${status} on --${status}-soft is ${r}:1`);
      for (const surface of LIGHT_SURFACES) {
        const s = contrast(`var(--${status})`, `var(${surface})`, LIGHT);
        if (s < 4.5) findings.push(`light: --${status} on ${surface} is ${s}:1`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('reads the text put on a status fill in both themes', () => {
    // The toast and the push step's mark. Dark's success is light enough that
    // white on it measured 2.26:1, which is what --status-contrast is for.
    const findings: string[] = [];
    for (const [theme, table] of [
      ['light', LIGHT],
      ['dark', DARK],
    ] as const)
      for (const status of ['success', 'danger']) {
        const r = contrast('var(--status-contrast)', `var(--${status})`, table);
        if (r < 4.5) findings.push(`${theme}: --status-contrast on --${status} is ${r}:1`);
      }
    expect(findings).toEqual([]);
  });

  it('reads the quiet text on the code surface, which is dark in both themes', () => {
    const findings: string[] = [];
    for (const [theme, table] of [
      ['light', LIGHT],
      ['dark', DARK],
    ] as const)
      for (const text of ['--code-text', '--code-dim']) {
        const r = contrast(`var(${text})`, 'var(--code-bg)', table);
        if (r < 4.5) findings.push(`${theme}: ${text} on --code-bg is ${r}:1`);
      }
    expect(findings).toEqual([]);
  });

  it('reads --accent-contrast on the accent fill, and --accent-text on a surface', () => {
    const findings: string[] = [];
    for (const [theme, table, surfaces] of [
      ['light', LIGHT, LIGHT_SURFACES],
      ['dark', DARK, DARK_SURFACES],
    ] as const) {
      const fill = contrast('var(--accent-contrast)', 'var(--accent)', table);
      if (fill < 4.5) findings.push(`${theme}: --accent-contrast on --accent is ${fill}:1`);
      for (const surface of surfaces) {
        const r = contrast('var(--accent-text)', `var(${surface})`, table);
        if (r < 4.5) findings.push(`${theme}: --accent-text on ${surface} is ${r}:1`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('leaves no raw hex in a component stylesheet without a reason', () => {
    /* §B2: "No component may use a raw hex value: only these tokens, plus the
     * few fixed values the spec lists (gradient end colours, syntax
     * colours)." The exceptions are named here so adding one is a decision,
     * not a habit. `#fff` on an --accent fill stays white in both themes,
     * which is what --accent-contrast says; the rest are the spec's own. */
    const ALLOWED = new Set([
      '#6c8cff', // .code-block .kw     syntax, on the always-dark code surface
      '#39c787', // .code-block .ok     syntax
      '#ff6c63', // .code-block .bad    syntax
      '#6c3fd1', // the brand gradient's far end (layout.css, features.css)
      '#0eb164', // --splash-brand-a
      '#15806b', // --splash-brand-b
      '#fff', // on an --accent fill or a dark overlay: white in both themes
      '#ffffff',
    ]);
    const sheets = [
      'base',
      'layout',
      'components',
      'features',
      'flexfields',
      'customer-data',
      'panes',
      'rules',
      'splash',
    ];
    const findings: string[] = [];
    for (const name of sheets) {
      const css = readFileSync(`${ROOT}packages/ui/src/styles/${name}.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const line of css.split('\n'))
        for (const hex of line.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [])
          if (!ALLOWED.has(hex.toLowerCase()) && !/^\s*--[\w-]+\s*:/.test(line))
            findings.push(`${name}.css: ${hex} in "${line.trim().slice(0, 60)}"`);
    }
    expect(findings).toEqual([]);
  });
});
