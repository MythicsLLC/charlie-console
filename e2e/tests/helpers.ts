import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

export const ACCOUNTS = {
  admin: { username: 'admin', role: 'Administrator', home: '/overview' },
  analyst: { username: 'user', role: 'Analyst', home: '/workspaces' },
  customer: { username: 'acme.customer', role: 'Customer', home: '/dashboard' },
} as const;

export type AccountKey = keyof typeof ACCOUNTS;

/** Signs in through the API (fast); the browser context keeps the cookie.
 *  Returns the session's CSRF token for direct API calls. */
export async function signIn(page: Page, who: AccountKey): Promise<string> {
  const response = await page.request.post('/api/auth/dev-login', {
    data: { username: ACCOUNTS[who].username },
  });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { csrfToken: string }).csrfToken;
}

/** Fails the test on any console error or uncaught exception, except the
 *  expected 401 from /api/me before sign-in. */
export function watchConsole(page: Page): () => void {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const where = msg.location().url;
    if (msg.text().includes('401') || where.endsWith('/api/me')) return;
    errors.push(`console: ${msg.text()} @ ${where}`);
  });
  return () => expect(errors, errors.join('\n')).toEqual([]);
}

export async function setTheme(page: Page, csrf: string, theme: 'light' | 'dark' | null): Promise<void> {
  const response = await page.request.put('/api/me/preferences', {
    data: { theme },
    headers: { 'X-CSRF-Token': csrf },
  });
  expect(response.status()).toBe(200);
}

// ------------------------------------------------ throwaway workspaces
export const WORKBOOK = fileURLToPath(new URL('../fixtures/Worker_customer_data.xlsx', import.meta.url));

export interface Made {
  id: number;
  name: string;
  personName: number;
  /** The Worker business object. */
  worker: number;
}

export async function csrf(request: APIRequestContext): Promise<string> {
  return ((await (await request.get('/api/me')).json()) as { csrfToken: string }).csrfToken;
}

/** A fresh workspace carrying the Worker business object, with `user` as a member. */
export async function makeWorkspace(admin: Page): Promise<Made> {
  const token = await csrf(admin.request);
  const catalog = (await (await admin.request.get('/api/catalog')).json()) as Array<{
    businessObjects: Array<{ id: number; name: string; components: Array<{ id: number; name: string }> }>;
  }>;
  const worker = catalog.flatMap((m) => m.businessObjects).find((b) => b.name === 'Worker')!;
  const pods = (await (await admin.request.get('/api/pods')).json()) as Array<{ id: number }>;
  const users = (await (await admin.request.get('/api/users')).json()) as Array<{ id: number; username: string }>;
  const name = `E2E journey ${test.info().project.name} ${Date.now().toString(36)}`;
  const response = await admin.request.post('/api/workspaces', {
    headers: { 'X-CSRF-Token': token },
    data: {
      name,
      podId: pods[0]!.id,
      componentIds: worker.components.map((c) => c.id),
      memberIds: [users.find((u) => u.username === 'user')!.id],
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const created = (await response.json()) as { id: number };
  return {
    id: created.id,
    name,
    personName: worker.components.find((c) => c.name === 'PersonName')!.id,
    worker: worker.id,
  };
}

export async function dropWorkspace(admin: Page, id: number): Promise<void> {
  const response = await admin.request.delete(`/api/workspaces/${id}`, {
    headers: { 'X-CSRF-Token': await csrf(admin.request) },
  });
  /* Checked, because a refused delete is silent otherwise and the workspace
     outlives the run. Every one of these also makes the analyst a member, so
     one left behind is one more workspace they can see for as long as the
     database lives - which is how a test that cleans up after itself ends up
     breaking a different test days later. */
  expect(response.status(), await response.text()).toBe(204);
}

/** Fills the library's table, which opens empty.
 *
 * The Rule Library is a search page: four hundred rules handed over on
 * arrival are four hundred rules nobody asked for, so the page opens on the
 * question and answers it when it is asked. "Show all" is the question
 * asked with nothing narrowed, which is what a test wanting every rule in
 * front of it means.
 *
 * A no-op once something has been asked - there is no resting block to
 * press then - so it is safe to call wherever rows are wanted. */
export async function showAllRules(page: Page): Promise<void> {
  const all = page.getByRole('button', { name: /^Show all / });
  const grid = page.getByRole('grid', { name: 'Rules' });
  /* Asked until the table is there, rather than once.
   *
   * The press can land on a button the page has painted and not yet wired,
   * and a press nothing is listening for is a press that never happened:
   * the resting block stays, the five seconds run out, and the test fails
   * somewhere it was only passing through. The library can also simply be
   * slow to answer the first time, which looks identical from here.
   *
   * Pressing again is safe either way - once a question has been asked
   * there is no resting block to press - so the cheap fix is to keep
   * asking. */
  await expect(async () => {
    if (await all.count()) await all.first().click();
    await expect(grid).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/** Opens a rule in the library and hands back the panel reading it.
 *
 * The page is the library's table, or it is one rule - never both, at any
 * width. Adding a rule opens it straight away, so there may be no row to
 * click by the time this is called; the row is clicked where there is one,
 * and either way what comes back is the panel the rule's name, standing and
 * actions are on. */
export async function openRule(page: Page, name: string): Promise<Locator> {
  const row = page.locator('.rule-row', { hasText: name });
  const panel = page.locator('.rule-detail');
  // The library opens on the question. Asked here where the rule is not
  // already the page: a rule that has just been created has taken it, and
  // there is no table to fill in behind it.
  if (!(await panel.filter({ hasText: name }).count())) await showAllRules(page);
  // The list may still be arriving - and on a phone there is no list to
  // arrive - so wait for whichever of the two this layout offers.
  await expect
    .poll(async () => (await row.count()) + (await panel.filter({ hasText: name }).count()))
    .toBeGreaterThan(0);
  if (await row.count()) await row.click();
  await expect(panel).toContainText(name);
  return panel;
}

/** Answers the "which rows" question a rule test asks, in whatever dialog
 *  is asking it: the Run button stays blocked until every picker in front
 *  of it has been told, and the lists behind them arrive over the network,
 *  so each is waited for rather than read once. */
export async function pickRows(dialog: Locator): Promise<void> {
  for (const picker of await dialog.locator('select').all()) {
    await expect.poll(async () => picker.locator('option').count()).toBeGreaterThan(1);
    await picker.selectOption({ index: 1 });
  }
}

/** The ids a seeded workspace's Worker and PersonName are known by here. */
interface Seeded {
  id: number;
  worker: number;
  personName: number;
}

/* The first workspace the picker in a rule's test dialog offers, with
 * Customer Data uploaded and PersonName staged.
 *
 * Trying a rule against a workspace transforms the component first, and a
 * transform needs a workbook: without one the API answers 409 "Upload the
 * Customer Data workbook first" and the dialog goes quiet. The seed ships no
 * workbook, so the two tests that try a rule used to pass only on a database
 * where some earlier run had uploaded one - green on a machine that had run
 * the suite before, and red on a clean one. This makes them carry their own.
 *
 * Idempotent: a workspace already staged is left as it is, so running the
 * suite twice over one database does not transform what the first run
 * validated.
 */
export async function stageFirstWorkspace(admin: Page): Promise<Seeded> {
  const token = await csrf(admin.request);
  const workspaces = (await (await admin.request.get('/api/workspaces')).json()) as Array<{
    id: number;
  }>;
  const id = workspaces[0]!.id;
  const base = `/api/workspaces/${id}`;
  // From the catalog, as `makeWorkspace` reads them: a workspace's journey
  // answers with its own progress, not with the tree's names.
  const catalog = (await (await admin.request.get('/api/catalog')).json()) as Array<{
    businessObjects: Array<{ id: number; name: string; components: Array<{ id: number; name: string }> }>;
  }>;
  const worker = catalog.flatMap((m) => m.businessObjects).find((b) => b.name === 'Worker')!;
  const personName = worker.components.find((c) => c.name === 'PersonName')!;

  const upload = await admin.request.post(`${base}/business-objects/${worker.id}/workbook`, {
    headers: { 'X-CSRF-Token': token },
    multipart: {
      file: {
        name: 'Worker_customer_data.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: readFileSync(WORKBOOK),
      },
    },
  });
  // 409 means a workbook is already there, which is the state this wanted.
  expect([201, 409], await upload.text()).toContain(upload.status());
  await admin.request.patch(`${base}/components/${personName.id}/progress`, {
    headers: { 'X-CSRF-Token': token },
    data: { sourceKeys: [{ key: 'PersonNumber', value: 'P{PersonNumber}' }] },
  });
  return { id, worker: worker.id, personName: personName.id };
}
