/* Role-based access, checked both in the UI and straight against the API:
 * the UI only hides what the server already refuses. */

import { expect, test } from '@playwright/test';

import { signIn } from './helpers';

const NAV = {
  admin: [
    'Overview',
    'Workspaces',
    'Run history',
    'Audit',
    'Logs',
    'Rule library',
    'Report Library',
    'Data collection templates',
    'HDL Library',
    'Pods',
    'Users',
    'AI assistant',
  ],
  analyst: [
    'My workspaces',
    'Run history',
    'Audit',
    'Logs',
    'Rule library',
    'Report Library',
    'Data collection templates',
    'Pods',
  ],
  customer: ['Dashboard'],
} as const;

for (const [who, labels] of Object.entries(NAV) as Array<[keyof typeof NAV, readonly string[]]>) {
  test(`${who} sees exactly their navigation`, async ({ page }) => {
    await signIn(page, who);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    // Each link is an aria-hidden icon glyph followed by its label.
    // (Labels are plain words, so they are safe inside a RegExp.)
    const exact = (label: string) => new RegExp(`^.?${label}$`);
    await expect(nav.getByRole('link')).toHaveText(labels.map(exact));
  });
}

test('a visitor at / is told what the console is, and signs in from there', async ({ page }) => {
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.locator('#hm-h1')).toBeVisible();
  // It says what the console is before it asks anybody to sign in: the whole
  // page is in the document from the start, every section of it there to be
  // read. What each section says is `home.spec.ts`'s to check.
  await expect(page.locator('main section[id]')).not.toHaveCount(0);
  await page.getByRole('link', { name: 'Sign in', exact: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
});

const ADMIN_ONLY = ['/overview', '/hdl-library', '/users', '/ai'];

for (const path of ADMIN_ONLY) {
  test(`an analyst opening ${path} is sent home`, async ({ page }) => {
    await signIn(page, 'analyst');
    await page.goto(path);
    await expect(page).toHaveURL(/\/workspaces$/);
  });
}

test('a customer cannot open workspace pages', async ({ page }) => {
  await signIn(page, 'customer');
  for (const path of ['/workspaces', '/logs', '/pods', '/rules']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/dashboard$/);
  }
});

test.describe('API', () => {
  test('refuses anonymous calls', async ({ request }) => {
    expect((await request.get('/api/me')).status()).toBe(401);
    expect((await request.put('/api/me/preferences', { data: { theme: 'dark' } })).status()).toBe(401);
  });

  test('refuses state changes without the CSRF token', async ({ page }) => {
    const csrf = await signIn(page, 'analyst');
    expect((await page.request.put('/api/me/preferences', { data: { theme: null } })).status()).toBe(403);
    const forged = await page.request.put('/api/me/preferences', {
      data: { theme: null },
      headers: { 'X-CSRF-Token': 'forged' },
    });
    expect(forged.status()).toBe(403);
    const ok = await page.request.put('/api/me/preferences', {
      data: { theme: null },
      headers: { 'X-CSRF-Token': csrf },
    });
    expect(ok.status()).toBe(200);
  });

  test('refuses sign-in for unknown accounts', async ({ request }) => {
    expect((await request.post('/api/auth/dev-login', { data: { username: 'mallory' } })).status()).toBe(401);
  });

  test('sets hardened headers', async ({ request }) => {
    const headers = (await request.get('/api/health')).headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toContain("default-src 'none'");
  });

  test('is ready', async ({ request }) => {
    expect(await (await request.get('/api/health/ready')).json()).toEqual({ status: 'ok' });
  });
});
