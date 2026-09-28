/* Phase 4.1 in the browser: an administrator stores a pod's service-account
 * password, keeps it through an edit, and clears it. The password is never
 * shown again. No call reaches Oracle: Test is not pressed here (the
 * handshake itself is covered by the API's recorded-response tests). */

import { expect, test, type Page } from '@playwright/test';

import { csrf, signIn } from './helpers';

const PASSWORD = 'e2e-Pässwörd-not-real';

async function throwawayPod(admin: Page): Promise<{ id: number; name: string }> {
  const name = `E2E-${test.info().project.name.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const created = await admin.request.post('/api/pods', {
    headers: { 'X-CSRF-Token': await csrf(admin.request) },
    data: {
      name,
      customer: 'E2E',
      env: 'Test',
      baseUrl: 'https://e2e.invalid',
      serviceAccount: 'SVC_E2E',
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  return { id: ((await created.json()) as { id: number }).id, name };
}

test('an administrator stores, keeps and clears a pod password', async ({ page }) => {
  await signIn(page, 'admin');
  const pod = await throwawayPod(page);
  try {
    await page.goto('/pods');
    const card = page.locator('.pod-card', { has: page.locator('.pod-name', { hasText: pod.name }) });
    await expect(card).toContainText('SVC_E2E (no password)');

    // Store it.
    await card.getByRole('button', { name: 'Edit' }).click();
    let dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await expect(dialog.getByText('No password stored')).toBeVisible();
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Save pod' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).not.toContainText('(no password)');

    // Editing something else keeps it; the field never shows it.
    await card.getByRole('button', { name: 'Edit' }).click();
    dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await expect(dialog.getByText(/^Stored · set by admin/)).toBeVisible();
    await expect(dialog.getByLabel('Password')).toHaveValue('');
    await dialog.getByLabel('Customer').fill('E2E renamed');
    await dialog.getByRole('button', { name: 'Save pod' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText('E2E renamed');
    await expect(card).not.toContainText('(no password)');
    expect(await page.content()).not.toContain(PASSWORD);

    // Clear it.
    await card.getByRole('button', { name: 'Edit' }).click();
    dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await dialog.getByRole('button', { name: 'Clear stored password' }).click();
    await expect(dialog.getByText('No password stored')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toContainText('SVC_E2E (no password)');
  } finally {
    await page.request.delete(`/api/pods/${pod.id}`, { headers: { 'X-CSRF-Token': await csrf(page.request) } });
  }
});

test('Test explains what it needs before calling the pod', async ({ page }) => {
  await signIn(page, 'admin');
  const pod = await throwawayPod(page);
  try {
    await page.goto('/pods');
    const card = page.locator('.pod-card', { has: page.locator('.pod-name', { hasText: pod.name }) });
    const testButton = card.getByRole('button', { name: 'Test' });
    await expect(testButton).toBeDisabled();
    await expect(testButton).toHaveAttribute('title', 'Set the service account and its password first');
  } finally {
    await page.request.delete(`/api/pods/${pod.id}`, { headers: { 'X-CSRF-Token': await csrf(page.request) } });
  }
});
