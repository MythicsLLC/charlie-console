// @vitest-environment node
/* The clone stays exact (PRODUCTION_PLAN.md §B6): every rule in the mockup's
 * light stylesheets that styles a class this app uses must be in the ported
 * CSS with the same values. The port once lost the mockup's late overrides
 * (the workspace grid's 10px gap, the phone stepper); this is what notices.
 *
 * Deliberate deviations are listed below, each with its reason. Anything
 * else is a finding: port the rule, or add it here and say why. */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(ROOT + path, 'utf8');

/** `media|selector` → what the port does instead, and why. */
const DEVIATIONS: Record<string, string> = {
  '|.btn[disabled]': 'ADR 0003: a blocked button keeps pointer events, so its tooltip can say why',
  '|.tree-node.active .tree-bo-progress': 'the count chip on the highlighted business object failed contrast',
  '|.segmented': 'margin-top: the mockup zeroes it inline at every use; the port never sets it',
  '|.dash': 'max-width: none undoes a cap the port never adds',
  '|.stat-card h3': 'the same rule on .stat-card .stat-title: a tile labels a number and is not a heading of the page',
  '|.dash-kpi b i': 'a unit beside a KPI: no KPI shows one',
  // Overridden further down the mockup's own stylesheet by its container queries.
  '@media(max-width:1100px)|.dash-kpis': 'dead in the mockup',
  '@media(max-width:1100px)|.dash-grid': 'dead in the mockup',
  '@media(max-width:1100px)|.dash-grid-even': 'dead in the mockup',
  '@media(max-width:560px)|.dash-kpis': 'dead in the mockup',
  // The context menu is Radix's (`ui/menu.tsx`), so the mockup's own
  // open/closed and highlight mechanisms have no counterpart in the port.
  '|.ctx-menu.show': 'the menu is mounted while it is open, not shown with a class',
  '|.ctx-menu-item:hover': 'replaced by [data-highlighted], which the pointer and the arrow keys both move',
  '|.ctx-menu-item.danger:hover': 'replaced by [data-highlighted], as above',
  '|.ctx-menu-item[disabled]': 'a menu item is a div with aria-disabled, not a disabled button: [data-disabled]',
  // The same for dialogs (`ui/modal.tsx`): Radix mounts one while it is
  // open, so the mockup's `.show` over `display: none` has no counterpart.
  // The port draws the dialog that is there and runs keyframes keyed on
  // Radix's own `data-state` instead - which is what made the mockup's
  // scale and fade run at all, the hardcoded class having meant they never
  // did (`styles/features.css`).
  '|.modal-overlay.show': 'a dialog is mounted while it is open, not shown with a class',
  '|.modal-overlay.show .modal-box': 'as above: the open state is the mounted state',
  // The Customer Data dialog's ledger (`customer-data.css`). The mockup drew
  // it as a div grid of three equal columns with a pill in the third; the
  // port draws a real <table>, so the row is a <tr> whose columns come from
  // the table and whose count is a cell, not a pill. The grid, the gap and
  // the padding the mockup put on `.excel-sheet` all belong to the cells now.
  '|.excel-sheet': 'the row is a <tr> in a real table: columns, padding and height come from .cd-table',
  '|.excel-sheet .pill': 'the count is a right-aligned tabular cell (.cd-rows), not a pill',
};

/** One property of one rule that deliberately differs, keyed "<rule> <property>".
 *  The rest of the rule is still held to the mockup, which `DEVIATIONS` above
 *  cannot do: naming a rule there stops checking all of it. */
const PROPERTY_DEVIATIONS: Record<string, string> = {
  '|.tree-panel width':
    'the pane is dragged wider, so the width is var(--tree-w) and the mockup’s 250px is its fallback',
  '|.ctx-menu position': 'Radix positions the wrapper around the menu; the menu itself must not position itself',
  // The library narrows by module as well as by category now, and the module
  // picker sits before the tabs. `margin-left: auto` on the tabs pushed them
  // apart; the picker carries it instead (`styles/features.css`).
  '|.rl-cats margin-left': 'the module picker before it takes the free space now',
  // The mockup's four transitions, and a fifth. Collapsed, the sidebar is
  // `visibility: hidden` as well as `opacity: 0` - otherwise it is off the
  // screen and nowhere else: find-in-page still matched its words, and a
  // contrast checker still measured its text. The delay is what keeps the
  // fade (`styles/layout.css`).
  '|.sidebar transition': 'visibility 0s is added, delayed by the fade, so hidden means hidden',
  '|.ctx-menu display': 'the menu is mounted while it is open rather than hidden with display: none',
  '|.modal-overlay display': 'a mounted dialog is a shown dialog; nothing hides it with display: none',
  '|.modal-overlay opacity': 'the way in is a keyframe, so the resting value is the dialog that is on screen',
  '|.modal-overlay transition': 'keyframes instead: a transition has no frame to run from on mount',
  '|.modal-box transform': 'as above: the scale is in modal-box-in, not a resting value waiting for a class',
  '|.modal-box opacity': 'as above',
  '|.modal-box transition': 'as above: modal-box-in and modal-box-out, which Radix waits for',
  '|.excel-icon font-size':
    'the strip’s glyph is a drawn <svg> sized by its own attribute, not an emoji sized by font-size',
  // §B2.2 again, for the status colours this time. The mockup writes #fff on
  // a --success or --danger fill. That works while the fill is dark, which it
  // is in light; dark's success is #3CC37D and carried white at 2.26:1. The
  // port names the foreground instead, and --status-contrast flips with the
  // theme. Light renders exactly what the mockup does.
  '|.toast.success color': 'white on a status fill only works in light: --status-contrast flips in dark',
  '|.toast.error color': 'white on a status fill only works in light: --status-contrast flips in dark',
  '|.push-step.is-done .push-step-mark color': 'as .toast.success, and the mark is the same fill',
  '|.push-step.is-failed .push-step-mark color': 'as .toast.error, and the mark is the same fill',
  // The code surface is dark in both themes, so this one is not about the
  // theme: the mockup's #6B7385 reads at 3.84:1 on it, and the same grey
  // carries the SQL editor's placeholder and its footer at 10.5px.
  '|.code-block .dim2 color': '--code-dim: #6B7385 measured 3.84:1 on the code surface',
};

type Rules = Map<string, Map<string, string>>;

const squash = (s: string): string => s.toLowerCase().replace(/\s+/g, '');

function selector(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*([>+~])\s*/g, '$1')
    .replace(/"/g, "'");
}

/** One spelling per value: prettier and the mockup's author format differently. */
function value(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s*\/\s*/g, '/')
    .replace(/(?<![\d.])0\.(\d)/g, '.$1')
    .replace(/(\.\d*?[1-9])0+(?!\d)/g, '$1')
    .replace('!important', '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
}

function splitSelectors(head: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of head) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts.filter((p) => p.trim());
}

function parse(css: string, into: Rules, media = ''): void {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const head = css.slice(i, open).trim();
    let depth = 1;
    let close = open + 1;
    while (close < css.length && depth) {
      if (css[close] === '{') depth++;
      if (css[close] === '}') depth--;
      close++;
    }
    const body = css.slice(open + 1, close - 1);
    if (/^@(media|container|supports)/.test(head)) parse(body, into, squash(head));
    else if (!head.startsWith('@')) {
      for (const sel of splitSelectors(head)) {
        const key = `${media}|${selector(sel)}`;
        const declarations = into.get(key) ?? new Map<string, string>();
        for (const declaration of body.split(';')) {
          const colon = declaration.indexOf(':');
          if (colon > 0) {
            declarations.set(declaration.slice(0, colon).trim().toLowerCase(), value(declaration.slice(colon + 1)));
          }
        }
        into.set(key, declarations);
      }
    }
    i = close;
  }
}

function load(paths: string[], until?: string): Rules {
  const rules: Rules = new Map();
  for (const path of paths) {
    let css = read(path);
    // The mockup's dark-only layout is not carried over (§B1).
    const cut = until && path.endsWith('layout.css') ? css.indexOf(until) : -1;
    if (cut > 0) css = css.slice(0, cut);
    parse(css.replace(/\/\*[\s\S]*?\*\//g, ''), rules);
  }
  return rules;
}

/** Every word in the app's and the UI package's components: a class is in use if it appears. */
function wordsInUse(): Set<string> {
  const words = new Set<string>();
  for (const dir of ['apps/web/src', 'packages/ui/src']) {
    for (const file of readdirSync(ROOT + dir, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.tsx') || file.endsWith('.test.tsx')) continue;
      for (const word of read(`${dir}/${file}`).match(/[a-zA-Z][\w-]+/g) ?? []) words.add(word);
    }
  }
  return words;
}

/** §B2.2: where the mockup colours text with --accent, the port uses --accent-text. */
const same = (theirs: string, ours: string): boolean =>
  theirs === ours || theirs.replaceAll('var(--accent)', 'var(--accent-text)') === ours;

describe('the ported CSS against the mockup', () => {
  const mockup = load(
    ['mockup/web/css/base.css', 'mockup/web/css/layout.css', 'mockup/web/css/components.css'],
    'Dark theme: global top bar',
  );
  const port = load(['base', 'layout', 'components', 'features'].map((name) => `packages/ui/src/styles/${name}.css`));
  const used = wordsInUse();

  it('has every mockup rule for the classes in use, with the same values', () => {
    expect(mockup.size).toBeGreaterThan(900); // the parser is reading the real thing
    const findings: string[] = [];
    for (const [key, declarations] of mockup) {
      const classes = [...key.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
      if (key.includes('data-theme') || classes.some((c) => c.startsWith('dk-'))) continue;
      if (classes.some((c) => !used.has(c)) || key in DEVIATIONS) continue;
      const ours = port.get(key);
      if (!ours) {
        findings.push(`missing: ${key}`);
        continue;
      }
      for (const [property, theirs] of declarations) {
        // A property the port drops on purpose is as much a deviation as one
        // it changes, so both branches consult the same list.
        if (`${key} ${property}` in PROPERTY_DEVIATIONS) continue;
        const mine = ours.get(property);
        if (mine === undefined) findings.push(`${key} lacks ${property}: ${theirs}`);
        else if (!same(theirs, mine)) findings.push(`${key} ${property}: mockup ${theirs}, port ${mine}`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('lists only deviations that still exist', () => {
    const stale = Object.keys(DEVIATIONS).filter((key) => !mockup.has(key));
    expect(stale).toEqual([]);
  });
});
