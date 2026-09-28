import { expect, type Page } from '@playwright/test';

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
