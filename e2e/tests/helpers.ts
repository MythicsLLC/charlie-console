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
  await admin.request.delete(`/api/workspaces/${id}`, { headers: { 'X-CSRF-Token': await csrf(admin.request) } });
}

/** Opens a rule in the library and hands back the panel reading it.
 *
 * The library is a list beside a panel. On a phone it is one or the other:
 * adding a rule opens it there and the list goes behind a `‹ All rules`.
 * So the row is clicked where there is a row to click, and either way what
 * comes back is the panel the rule's name, standing and actions are on. */
export async function openRule(page: Page, name: string): Promise<Locator> {
  const row = page.locator('.rule-item', { hasText: name });
  const panel = page.locator('.rule-detail');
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
