/* Phase 2 in the browser: open a workspace, upload Customer Data, work a
 * component through Attributes, Keys, Transform and Review, and see the
 * progress survive a reload and reach another user. Each test works in its
 * own workspace, created and deleted through the API. */

import { fileURLToPath } from 'node:url';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { signIn } from './helpers';

const WORKBOOK = fileURLToPath(new URL('../fixtures/Worker_customer_data.xlsx', import.meta.url));

interface Made {
  id: number;
  name: string;
  personName: number;
}

async function csrf(request: APIRequestContext): Promise<string> {
  return ((await (await request.get('/api/me')).json()) as { csrfToken: string }).csrfToken;
}

/** A fresh workspace carrying the Worker business object, with `user` as a member. */
async function makeWorkspace(admin: Page): Promise<Made> {
  const token = await csrf(admin.request);
  const catalog = (await (await admin.request.get('/api/catalog')).json()) as Array<{
    businessObjects: Array<{ name: string; components: Array<{ id: number; name: string }> }>;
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
  return { id: created.id, name, personName: worker.components.find((c) => c.name === 'PersonName')!.id };
}

async function dropWorkspace(admin: Page, id: number): Promise<void> {
  await admin.request.delete(`/api/workspaces/${id}`, { headers: { 'X-CSRF-Token': await csrf(admin.request) } });
}

test('an analyst uploads Customer Data and works PersonName through to Review', async ({ page, browser }) => {
  test.setTimeout(90_000); // six steps, two users
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}`);

    // The business-object screen opens first.
    await expect(page.getByRole('heading', { name: 'Worker', level: 1 })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText(`${ws.name}›Worker`);

    // Upload the workbook: two of its sheets match components.
    await page.getByRole('button', { name: 'Upload Customer Data' }).click();
    const dialog = page.getByRole('dialog', { name: /Upload Customer Data/ });
    await dialog.getByLabel('Choose the Customer Data workbook').setInputFiles(WORKBOOK);
    await dialog.getByRole('button', { name: 'Upload workbook' }).click();
    await expect(page.locator('.toast')).toContainText(
      'Uploaded Worker_customer_data.xlsx → 2 of 6 components in Worker',
    );
    await expect(page.locator('.bo-card', { hasText: 'Upload Customer Data' })).toContainText('Uploaded');

    // PersonName opens on its first to-do, Attributes, pinned in the URL so
    // finishing the step doesn't move the page.
    await page.locator('.bo-comp', { hasText: 'PersonName' }).click();
    await expect(page).toHaveURL(new RegExp(`/workspaces/${ws.id}\\?c=${ws.personName}&step=2$`));
    await expect(page.getByRole('heading', { name: 'Check the attributes' })).toBeVisible();
    await page.getByRole('button', { name: 'Looks right' }).click();
    await expect(page.locator('.step-done-tag')).toContainText('Reviewed by user');

    // Keys.
    await page.getByRole('button', { name: /^Next: Source key mapping/ }).click();
    await page.getByRole('button', { name: 'Open source keys editor' }).click();
    const editor = page.getByRole('dialog', { name: 'Source Keys Editor' });
    await editor.getByLabel('Select source key attribute').selectOption('PersonNumber');
    await editor.getByLabel('Value for PersonNumber').fill('P');
    await editor.getByRole('button', { name: '{PersonNumber}', exact: true }).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await editor.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.step-done-tag')).toContainText('1 attribute mapped');

    // Transform.
    await page.getByRole('button', { name: /^Next: Transformation Excel/ }).click();
    await page.getByRole('button', { name: 'Transform customer Excel' }).click();
    await expect(page.locator('.toast')).toContainText('Transformed 6 rows');
    await expect(page.getByRole('region', { name: 'Transformed rows preview' })).toContainText('P100023');

    // Review: the .dat is built from those rows.
    await page.getByRole('button', { name: 'Review' }).click();
    const dat = page.getByLabel('PersonName.dat preview');
    await expect(dat).toContainText('METADATA|PersonName|LegislationCode');
    await expect(dat).toContainText('MERGE|GB|GLOBAL|P100023|2024-01-15|Whitfield');
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download .dat' }).click();
    expect((await download).suggestedFilename()).toBe('PersonName.dat');
    await page.getByRole('button', { name: 'Looks good' }).click();
    await expect(page.locator('.jr-step.is-current')).toHaveClass(/is-done/);

    // It all survives a reload, and an administrator sees the same.
    await page.reload();
    await expect(page.locator('.jr-step', { hasText: 'Transform' })).toHaveClass(/is-done/);
    await admin.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=4`);
    await expect(admin.locator('.step-done-tag')).toContainText('by user');
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test('Validate lists what it is waiting on, with links to each step', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=8`);
    const blocked = page.locator('.jr-blocked');
    await expect(blocked).toContainText('Customer Data upload');
    await expect(blocked).toContainText('Source key mapping');
    await expect(blocked).toContainText('Transformation Excel');
    await expect(page.getByRole('button', { name: 'Validate', exact: true })).toBeDisabled();
    await blocked.getByRole('button', { name: 'Go to step' }).first().click();
    await expect(page).toHaveURL(/step=1$/);
    await expect(page.getByRole('heading', { name: 'Upload the Customer Data workbook' })).toBeVisible();
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test('an administrator changes attributes; an analyst cannot', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await admin.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=2`);
    const include = admin.getByRole('switch', { name: 'Include: FirstName' });
    await expect(include).toHaveAttribute('aria-checked', 'true');
    await include.click();
    await expect(include).toHaveAttribute('aria-checked', 'false');

    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=2`);
    const locked = page.getByRole('switch', { name: 'Include: FirstName' });
    await expect(locked).toHaveAttribute('aria-checked', 'false');
    await expect(locked).toBeDisabled();
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test('the tree folds to a rail and back', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}`);
    await page.getByRole('button', { name: 'Hide HDL structure' }).click();
    await expect(page.locator('.tree-panel.is-collapsed')).toBeVisible();
    await page.getByRole('button', { name: 'Show HDL structure' }).click();
    await expect(page.getByRole('tree')).toBeVisible();
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test('someone who is not a member cannot open the workspace', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    // Priya is not a member.
    const priya = await browser.newPage();
    await priya.request.post('/api/auth/dev-login', { data: { username: 'Priya' } });
    expect((await priya.request.get(`/api/workspaces/${ws.id}/journey`)).status()).toBe(404);
    await priya.goto(`/workspaces/${ws.id}`);
    await expect(priya.getByText("doesn't exist, or you don't have access")).toBeVisible();
    await priya.close();
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});
