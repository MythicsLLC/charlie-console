import { expect, test } from '@playwright/test';

import { ACCOUNTS, signIn, watchConsole, type AccountKey } from './helpers';

test('a visitor without a session is sent to sign-in', async ({ page }) => {
  const clean = watchConsole(page);
  await page.goto('/overview');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  clean();
});

for (const who of Object.keys(ACCOUNTS) as AccountKey[]) {
  test(`${who} signs in through the form and lands on their home page`, async ({ page }) => {
    const clean = watchConsole(page);
    const account = ACCOUNTS[who];
    await page.goto('/login');
    await page.getByLabel('Account').selectOption(account.username);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`${account.home}$`));
    await expect(page.locator('.role-chip')).toHaveText(account.role);
    clean();
  });
}

test('the session survives a reload and ends on sign-out', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/users');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible();

  const menu = page.getByRole('button', { name: 'Show navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get('/api/me')).status()).toBe(401);
});

test('SSO rejection is explained on the sign-in page', async ({ page }) => {
  await page.goto('/login?error=not_provisioned');
  await expect(page.getByRole('alert')).toContainText('has not been given access');
});
