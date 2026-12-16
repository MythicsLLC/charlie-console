/* Writes the mockup down as text: docs/mockup/<page>.md holds the structure
 * of each page and dialog (tags, classes, labels), so matching the mockup
 * means reading a file, not running it and looking at screenshots.
 *
 *   pnpm --filter @charlie/e2e mockup:outline
 *
 * It starts the mockup itself on a spare port, with freshly seeded data, and
 * never saves anything: it opens dialogs and closes them. Rerun it only if
 * mockup/ changes (it is frozen, so normally never). Values live in
 * mockup/web/css/; this records which classes go where. */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = `${ROOT}docs/mockup/`;
const PORT = 8429;
const BASE = `http://127.0.0.1:${PORT}/`;

/** A dialog to open: the clicks that lead to it (button text, or a CSS selector starting with "css="). */
const dialog = (name, ...clicks) => ({ name, clicks });

const PAGES = [
  { file: 'overview', route: 'overview', source: 'pages/overview.js', dialogs: [] },
  {
    file: 'workspaces',
    route: 'workspaces',
    source: 'pages/workspaces.js, wizards/workspace.js, wizards/structure.js',
    dialogs: [
      dialog('New workspace', '+ New workspace'),
      dialog('Edit structure', 'Edit structure'),
      dialog('Clone', 'Clone'),
    ],
  },
  {
    file: 'workspace-business-object',
    route: 'workspaces/1',
    title: 'Workspace: the business-object screen',
    source: 'views/workspaceDetail.js, views/boScreen.js, views/bundle.js, views/pushStatus.js',
    before: ['css=.tree-node:has-text("Worker")'],
    dialogs: [
      dialog('Upload Customer Data', 'Upload Excel…'),
      dialog('Create DAT file', 'Generate HDL'),
      dialog('Push to cloud', 'Load to Cloud'),
      dialog('Edit structure (from the tree)', 'css=.tree-edit'),
    ],
  },
  {
    file: 'workspace-component',
    route: 'workspaces/1',
    title: 'Workspace: a component and its nine steps',
    source: 'views/journey/journey.js, views/journey/steps.js, views/journey/status.js',
    before: ['css=.tree-node:has-text("Worker")', 'css=.tree-node:has-text("PersonName")'],
    steps: 9,
    dialogs: [],
  },
  { file: 'runs', route: 'runs', source: 'pages/runs.js', dialogs: [dialog('Run detail', 'Detail')] },
  {
    file: 'audit',
    route: 'cloudUpload',
    source: 'pages/cloudUpload.js, views/pushStatus.js',
    dialogs: [dialog('An upload', 'css=tr.audit-row')],
  },
  { file: 'logs', route: 'logs', source: 'pages/logs.js', dialogs: [] },
  {
    file: 'rules',
    route: 'rules',
    source: 'pages/rules.js, wizards/rule.js',
    dialogs: [dialog('New rule', '+ New rule'), dialog('A rule’s SQL', 'SQL'), dialog('Edit rule', 'Edit')],
  },
  {
    file: 'report-library',
    route: 'reportLibrary',
    source: 'pages/reportLibrary.js, reportLibraryData.js',
    dialogs: [
      dialog('Add by path', '+ Add by path'),
      dialog('Browse BI catalog', 'Browse BI catalog'),
      dialog('Configure', 'Configure'),
      dialog('Run', 'Run'),
    ],
  },
  {
    file: 'hdl-library',
    route: 'hdlLibrary',
    source: 'pages/hdlLibrary.js, hdlLibraryData.js',
    dialogs: [
      dialog('Add module', '+ Add module'),
      dialog('Add BO', '+ Add BO'),
      dialog('Add Component', '+ Add Component'),
      dialog('Add template file', '+ Add template file'),
    ],
  },
  {
    file: 'pods',
    route: 'pods',
    source: 'pages/pods.js, ui/miscSetup.js',
    dialogs: [
      dialog('Add pod', '+ Add pod'),
      dialog('Edit pod', 'Edit'),
      dialog('Miscellaneous setup', 'Miscellaneous setup'),
      dialog('Load Common Lookup and ValueSets', 'Load Common Lookup and ValueSets'),
    ],
  },
  {
    file: 'users',
    route: 'users',
    source: 'pages/users.js',
    dialogs: [dialog('Add user', '+ Add user'), dialog('Access', 'Access')],
  },
  { file: 'ai-assistant', route: 'models', source: 'pages/models.js', dialogs: [] },
  {
    file: 'dashboard',
    route: 'dashboard',
    user: 'acme.customer',
    source: 'pages/dashboard.js',
    dialogs: [dialog('An upload', 'css=.dash-event')],
  },
  {
    file: 'analyst-workspaces',
    route: 'workspaces',
    user: 'user',
    title: 'My workspaces (analyst)',
    source: 'pages/workspaces.js',
    dialogs: [],
  },
];

/** Runs in the page: the element as an indented outline. */
function outline(selector) {
  const KEEP = [
    'placeholder',
    'title',
    'aria-label',
    'type',
    'data-act',
    'role',
    'aria-pressed',
    'disabled',
    'href',
    'for',
  ];
  const clip = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const shape = (el) => `${el.tagName}.${[...el.classList].sort().join('.')}`;
  const lines = [];

  function walk(el, depth) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style') return;
    const pad = '  '.repeat(depth);
    const classes = [...el.classList].map((c) => `.${c}`).join('');
    const attrs = KEEP.filter((a) => el.hasAttribute(a))
      .map((a) => (el.getAttribute(a) === '' ? a : `${a}="${clip(el.getAttribute(a), 60)}"`))
      .join(' ');
    const text = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(' ');
    const hidden = getComputedStyle(el).display === 'none';
    let line = `${pad}${tag}${classes}`;
    if (attrs) line += ` [${attrs}]`;
    if (text) line += ` "${clip(text.replace(/\s+/g, ' '))}"`;
    if (hidden) line += '  (hidden at this width)';
    lines.push(line);
    if (hidden) return;
    if (tag === 'svg') {
      const inside = [...new Set([...el.querySelectorAll('*')].map((c) => shape(c).toLowerCase()))];
      if (inside.length) lines.push(`${pad}  (draws: ${clip(inside.join(', '), 160)})`);
      return;
    }
    // Repeated siblings: a row or a card once, then a count. Cells, headings
    // and buttons are all shown, since each says something different.
    const children = [...el.children];
    for (let i = 0; i < children.length;) {
      let j = i;
      while (j < children.length && shape(children[j]) === shape(children[i])) j++;
      const small = ['TH', 'TD', 'BUTTON', 'SPAN', 'LABEL', 'INPUT', 'DT', 'DD'].includes(children[i].tagName);
      const shown = Math.min(j - i, small ? 12 : tag === 'select' ? 3 : 1);
      for (let k = i; k < i + shown; k++) walk(children[k], depth + 1);
      if (j - i > shown)
        lines.push(`${pad}  … ${j - i - shown} more ${shape(children[i]).toLowerCase().replace(/\.$/, '')}`);
      i = j;
    }
  }

  const root = document.querySelector(selector);
  if (!root) return null;
  walk(root, 0);
  return lines.join('\n');
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fence = (text) => '```text\n' + text + '\n```\n';

async function click(page, target) {
  const locator = target.startsWith('css=')
    ? page.locator(target.slice(4))
    : // Something to press with exactly this label, not a heading that says the same.
      page
        .locator('#content :is(button, a, [data-act])')
        .filter({ hasText: new RegExp(`^\\s*${escape(target)}\\s*$`) });
  await locator.first().click({ timeout: 4000 });
  await page.waitForTimeout(350);
}

async function open(page, route, user, before = []) {
  await page.addInitScript((who) => {
    localStorage.setItem('charlie-user', who);
    localStorage.setItem('charlie-theme', 'light');
  }, user);
  await page.goto(`${BASE}#/${route}`);
  await page.reload();
  await page.waitForSelector('#content .page');
  await page.waitForTimeout(500);
  for (const target of before) await click(page, target);
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('The mockup did not start');
}

const server = spawn('python', ['mockup/run.py', '--reset', '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
const browser = await chromium.launch();
const index = [];
const skipped = [];
try {
  await waitForServer();
  mkdirSync(OUT, { recursive: true });

  for (const spec of PAGES) {
    const user = spec.user ?? 'admin';
    const context = await browser.newContext({ viewport: { width: 1536, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    await open(page, spec.route, user, spec.before);
    const title = spec.title ?? (await page.locator('#crumb').innerText()).replace(/^⌂\s*/, '').trim();
    let md = `# ${title}\n\n`;
    md += `- **Mockup route:** \`#/${spec.route}\`, signed in as \`${user}\`\n`;
    md += `- **Source:** ${spec.source
      .split(', ')
      .map((s) => `\`mockup/web/js/${s}\``)
      .join(', ')}\n`;
    md += `- **Breadcrumb:** ${(await page.locator('#crumb').innerText()).replace(/\s+/g, ' ').trim()}\n\n`;
    md += `## Page\n\n${fence(await page.evaluate(outline, '#content'))}`;

    for (let step = 1; step <= (spec.steps ?? 0); step++) {
      await page
        .locator('.jr-step')
        .nth(step - 1)
        .click();
      await page.waitForTimeout(350);
      const label = (
        await page
          .locator('.jr-step')
          .nth(step - 1)
          .innerText()
      )
        .replace(/\s+/g, ' ')
        .trim();
      md += `\n## Step ${step}: ${label}\n\n${fence(await page.evaluate(outline, '.jr-panel'))}`;
    }

    for (const d of spec.dialogs) {
      try {
        for (const target of d.clicks) await click(page, target);
        await page.waitForSelector('.modal-overlay .modal-box', { state: 'visible', timeout: 3000 });
        md += `\n## Dialog: ${d.name}\n\nOpened by: ${d.clicks.map((c) => `\`${c}\``).join(' then ')}\n\n`;
        md += fence(await page.evaluate(outline, '.modal-overlay .modal-box'));
      } catch (err) {
        skipped.push(`${spec.file}: ${d.name} (${String(err.message).split('\n')[0]})`);
      }
      // Nothing is saved: a fresh load puts the page back as it was.
      await open(page, spec.route, user, spec.before);
    }

    writeFileSync(`${OUT}${spec.file}.md`, md);
    index.push(
      `| [${title}](${spec.file}.md) | \`#/${spec.route}\` | ${user} | ${spec.dialogs.map((d) => d.name).join(', ') || '—'} |`,
    );
    console.log(`wrote ${spec.file}.md (${md.split('\n').length} lines)`);
    if (spec === PAGES[0]) {
      const shell = `# The shell\n\nThe sidebar and the top bar, around every page.\n\n- **Source:** \`mockup/web/index.html\`, \`mockup/web/js/router.js\`, \`mockup/web/css/layout.css\`\n\n## Sidebar\n\n${fence(
        await page.evaluate(outline, '.sidebar'),
      )}\n## Top bar\n\n${fence(await page.evaluate(outline, '.topbar'))}`;
      writeFileSync(`${OUT}shell.md`, shell);
    }
    await context.close();
  }

  const readme = `# The mockup, written down

The structure of every page and dialog in \`mockup/\`: which elements, which
classes, which labels. Read the page you are working on instead of running the
mockup and taking screenshots.

**Generated** by \`e2e/tools/mockup-outline.mjs\`
(\`pnpm --filter @charlie/e2e mockup:outline\`). Do not edit by hand. The
mockup is frozen, so these only change if it does.

| Page | Route | As | Dialogs |
| --- | --- | --- | --- |
| [The shell](shell.md) | every page | admin | — |
${index.join('\n')}

## Reading an outline

\`\`\`text
div.stat-card                      an element and its classes
  h3 "Pushes"                      its own text, in quotes
  button.btn [data-act="add"]      attributes that matter, in brackets
  … 4 more tr.audit-row            repeats: one row or card in full, then a count
  div.jr-compact  (hidden at this width)
\`\`\`

- Taken at 1536×900, light theme, with the seed data (\`mockup/data/seed.json\`).
- **Values are not here.** Sizes, colours and spacing are in
  \`mockup/web/css/\`, and \`apps/web/src/app/mockupParity.test.ts\` holds the
  port to them. This says where each class goes.
- The dark theme is not recorded: it is not carried over (plan §B1).
${skipped.length ? `\n## Not captured\n\n${skipped.map((s) => `- ${s}`).join('\n')}\n` : ''}`;
  writeFileSync(`${OUT}README.md`, readme);
  if (skipped.length) console.log(`\nnot captured:\n  ${skipped.join('\n  ')}`);
} finally {
  await browser.close();
  server.kill();
}
