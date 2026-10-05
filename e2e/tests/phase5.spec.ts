/* Phase 5 in the browser: the customer dashboard (their pods only), the
 * Audit page with its CSV exports, and the activity trail for administrators. */

import { expect, test } from '@playwright/test';

import { csrf, signIn } from './helpers';

test('a customer reads how their loads went, pod by pod, and exports their pushes', async ({ page }) => {
  await signIn(page, 'customer');
  await page.goto('/dashboard');
  // One plain sentence on how their data is doing, and the share that landed cleanly.
  await expect(page.getByRole('heading', { name: /load/i, level: 1 })).toBeVisible();
  await expect(page.getByRole('img', { name: /% of finished loads went in cleanly$/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Loads per day over the last 14 days' })).toBeVisible();
  const cards = page.getByRole('region', { name: 'Your pods' }).getByRole('button');
  await expect(cards.first()).toBeVisible();
  // acme.customer is linked to the ACME pods only.
  for (const name of await cards.locator('.dash-pod-head b').allTextContents()) expect(name).toContain('ACME');
  // A pod's card is also the filter: everything on the page follows it.
  await cards.first().click();
  await expect(cards.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dash-hero-meta')).toContainText(/Showing ACME-\w+ only/);
  await page.getByRole('button', { name: '30 days' }).click();
  await expect(page.getByRole('group', { name: 'Loads per day over the last 30 days' })).toBeVisible();

  const csv = await page.request.get((await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href')) ?? '');
  expect(csv.status()).toBe(200);
  expect(csv.headers()['content-type']).toContain('text/csv');
  expect((await csv.text()).replace(/^\uFEFF/, '').split('\n')[0]).toContain('Upload,Started,Finished,Status');
});

test('the Audit page lists pushes and, for administrators, the activity trail', async ({ page }) => {
  await signIn(page, 'admin');
  // Something to find in the trail: an audited change, undone afterwards.
  const headers = { 'X-CSRF-Token': await csrf(page.request) };
  const name = `AUDIT-${test.info().project.name.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const made = await page.request.post('/api/pods', { headers, data: { name, customer: 'Audit', env: 'Test' } });
  expect(made.status()).toBe(201);
  const podId = ((await made.json()) as { id: number }).id;
  await page.goto('/audit');
  await expect(page.getByRole('heading', { name: 'Audit', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Pushes' })).toBeVisible();
  const failed = page.getByRole('button', { name: 'Failed', exact: true });
  await failed.click();
  await expect(failed).toHaveAttribute('aria-pressed', 'true');

  const activity = page.getByRole('region', { name: 'Activity' });
  await expect(activity).toBeVisible();
  await page.getByLabel('Entity').selectOption('pod');
  await expect(activity).toContainText(name);
  const exported = await page.request.get(
    (await page.locator('a', { hasText: 'Export CSV' }).last().getAttribute('href')) ?? '',
  );
  expect(exported.status()).toBe(200);
  const text = (await exported.text()).replace(/^\uFEFF/, '');
  expect(text.split('\n')[0]).toContain('When,Who,Action,Entity');
  expect(text).toContain(name);
  await page.request.delete(`/api/pods/${podId}`, { headers });
});

test('analysts see pushes but not the activity trail', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/audit');
  await expect(page.getByRole('region', { name: 'Pushes' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Activity' })).toHaveCount(0);
  expect((await page.request.get('/api/audit/events')).status()).toBe(403);
});
