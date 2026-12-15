/* Phase 4.1 in the browser: an administrator stores a pod's service-account
 * password, keeps it through an edit, and clears it. The password is never
 * shown again. No call reaches Oracle: Test is not pressed here (the
 * handshake itself is covered by the API's recorded-response tests). */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { csrf, signIn, WORKBOOK } from './helpers';

const PASSWORD = 'e2e-Pässwörd-not-real';

/** A pod's line on the Pods page. One row a pod, as the workspace list is. */
const podRow = (page: Page, name: string) =>
  page.locator('.row-item', { has: page.locator('.pod-name', { hasText: name }) });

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
    const row = podRow(page, pod.name);

    // Store it. Whether a password is stored is said in the dialog that
    // stores it, not on the row: the row says what it is, not how it is set
    // up.
    await row.getByRole('button', { name: 'Edit' }).click();
    let dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await expect(dialog.getByText('No password stored')).toBeVisible();
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Store the password' }).click();
    await expect(dialog.getByText(/^Stored · set by admin/)).toBeVisible();
    await dialog.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // Editing something else keeps it; the field never shows it.
    await row.getByRole('button', { name: 'Edit' }).click();
    dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await expect(dialog.getByText(/^Stored · set by admin/)).toBeVisible();
    await expect(dialog.getByLabel('Password')).toHaveValue('');
    await dialog.getByLabel('Customer').fill('E2E renamed');
    await dialog.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText('E2E renamed');
    expect(await page.content()).not.toContain(PASSWORD);

    // Clear it.
    await row.getByRole('button', { name: 'Edit' }).click();
    dialog = page.getByRole('dialog', { name: `Edit ${pod.name}` });
    await dialog.getByRole('button', { name: 'Clear stored password' }).click();
    await expect(dialog.getByText('No password stored')).toBeVisible();
    await dialog.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  } finally {
    await page.request.delete(`/api/pods/${pod.id}`, { headers: { 'X-CSRF-Token': await csrf(page.request) } });
  }
});

test('Test explains what it needs before calling the pod', async ({ page }) => {
  await signIn(page, 'admin');
  const pod = await throwawayPod(page);
  try {
    await page.goto('/pods');
    const testButton = podRow(page, pod.name).getByRole('button', { name: 'Test' });
    await expect(testButton).toBeDisabled();
    await expect(testButton).toHaveAttribute('title', 'Set the service account and its password first');
  } finally {
    await page.request.delete(`/api/pods/${pod.id}`, { headers: { 'X-CSRF-Token': await csrf(page.request) } });
  }
});

// ------------------------------------------------ Phase 4.2: the .dat file
test('an analyst generates Worker.dat and downloads exactly what was stored', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const token = await csrf(admin.request);
  const headers = { 'X-CSRF-Token': token };
  const catalog = (await (await admin.request.get('/api/catalog')).json()) as Array<{
    businessObjects: Array<{ id: number; name: string; components: Array<{ id: number; name: string }> }>;
  }>;
  const worker = catalog.flatMap((m) => m.businessObjects).find((b) => b.name === 'Worker')!;
  const personName = worker.components.find((c) => c.name === 'PersonName')!.id;
  const pods = (await (await admin.request.get('/api/pods')).json()) as Array<{ id: number }>;
  const users = (await (await admin.request.get('/api/users')).json()) as Array<{ id: number; username: string }>;
  const made = await admin.request.post('/api/workspaces', {
    headers,
    data: {
      name: `E2E dat ${test.info().project.name} ${Date.now().toString(36)}`,
      podId: pods[0]!.id,
      componentIds: [personName],
      memberIds: [users.find((u) => u.username === 'user')!.id],
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const ws = ((await made.json()) as { id: number }).id;
  const base = `/api/workspaces/${ws}`;
  try {
    const upload = await admin.request.post(`${base}/business-objects/${worker.id}/workbook`, {
      headers,
      multipart: {
        file: {
          name: 'Worker_customer_data.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer: readFileSync(WORKBOOK),
        },
      },
    });
    expect(upload.status(), await upload.text()).toBe(201);
    await admin.request.patch(`${base}/components/${personName}/progress`, {
      headers,
      data: { sourceKeys: [{ key: 'PersonNumber', value: 'P{PersonNumber}' }] },
    });
    expect((await admin.request.post(`${base}/components/${personName}/transform`, { headers })).status()).toBe(200);
    const run = await admin.request.post(`${base}/components/${personName}/validate`, { headers });
    expect(run.status(), await run.text()).toBe(201);

    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws}`);
    const card = page.locator('.bo-card', { hasText: 'Create DAT file' });
    await card.getByRole('button', { name: 'Generate HDL' }).click();
    await expect(page.locator('.toast')).toContainText('Generated Worker.dat');
    await expect(card).toContainText('Worker.dat · 1 component · 6 records');

    const stored = (await (await page.request.get(`${base}/business-objects/${worker.id}/dat`)).json()) as {
      sha256: string;
    };
    await expect(card).toContainText(stored.sha256.slice(0, 12));
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.getByRole('link', { name: 'Download HDL file' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('Worker.dat');
    const bytes = readFileSync((await download.path())!);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(stored.sha256);

    // And the workbook that was uploaded comes back off the card it was
    // uploaded from, as the file it went up as.
    const data = page.locator('.bo-card', { hasText: 'Upload Customer Data' });
    const [book] = await Promise.all([
      page.waitForEvent('download'),
      data.getByRole('link', { name: 'Download' }).click(),
    ]);
    expect(book.suggestedFilename()).toBe('Worker_customer_data.xlsx');
    expect(readFileSync((await book.path())!).equals(readFileSync(WORKBOOK))).toBe(true);
  } finally {
    // Checked, as `dropWorkspace` is: a refused delete leaves a workspace
    // the analyst is a member of behind for as long as the database lives.
    const dropped = await admin.request.delete(`/api/workspaces/${ws}`, {
      headers: { 'X-CSRF-Token': await csrf(admin.request) },
    });
    expect(dropped.status(), await dropped.text()).toBe(204);
    await admin.close();
  }
});

// ------------------------------------------- Phase 4.3: push to the pod
test('Upload to Cloud is on the business object screen, and says why a push is blocked', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/workspaces/1');

  // In place, under the cards: nothing is opened to reach it.
  const panel = page.getByRole('region', { name: 'Upload Worker to the cloud' });
  await expect(panel.getByRole('heading', { name: /^Upload to Cloud · Worker → / })).toBeVisible();
  await expect(panel.getByText('Nothing pushed to', { exact: false })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Pushing is on in this stack (HDL_PUSH_ENABLED=true), so the reason the
  // button carries is a real gate and not the switch: the seeded pod has no
  // service account, and nothing has generated a .dat for this workspace.
  //
  // One button sends the file, and it carries the gate: an import reaches
  // the pod as surely as a load does. Loading is a separate press, made
  // afterwards against the data set the import left in the pod.
  const card = page.locator('.bo-card', { hasText: 'Push to cloud' });
  const start = card.getByRole('button', { name: 'Import only' });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAttribute('title', /service account and password|Generate the \.dat first/);
  await expect(start).not.toHaveAttribute('title', /turned off on this server/);
  await expect(card.getByRole('button', { name: 'Import and load' })).toHaveCount(0);
});

// -------------------------------------------------------------- Logs page
test('the Logs page lists calls to pods, and filters them', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/logs');
  await expect(page.getByRole('heading', { name: 'Logs', level: 1 })).toBeVisible();
  const table = page.getByRole('region', { name: 'Calls made to pods' });
  await expect(table.getByRole('columnheader', { name: 'Endpoint' })).toBeVisible();
  // Nothing is pushed in the CI stack, so the table explains itself.
  await expect(table).toContainText(/No calls yet|newest first/);

  const errors = page.getByRole('button', { name: /^Errors only/ });
  await expect(errors).toHaveAttribute('aria-pressed', 'false');
  await errors.click();
  await expect(errors).toHaveAttribute('aria-pressed', 'true');
  const post = page.getByRole('button', { name: 'POST', exact: true });
  await post.click();
  await expect(post).toHaveAttribute('aria-pressed', 'true');

  // One upload's calls, with a way back to all of them.
  await page.goto('/logs/987654');
  const scope = page.getByRole('link', { name: /Upload #987654/ });
  await expect(scope).toBeVisible();
  await scope.click();
  await expect(page).toHaveURL(/\/logs$/);
});

// ------------------------------------------ Phase 4.4: BI Publisher reports
test('an administrator adds a report, and pods offer to load it', async ({ page }) => {
  await signIn(page, 'admin');
  const name = `E2E report ${test.info().project.name} ${Date.now().toString(36)}`;
  await page.goto('/reports');
  await page.getByRole('button', { name: '+ Add report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add report' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Catalog path').fill('/Custom/Charlie/Legislations.xdo');
  await dialog.getByLabel('Table').fill('ref_legislation');
  await dialog.getByRole('button', { name: 'Add report' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('ref_legislation');

  // A pod without a password can't load it yet, and says why.
  const pod = await throwawayPod(page);
  try {
    await page.goto('/pods');
    const load = podRow(page, pod.name).getByRole('button', { name: 'Choose reports…' });
    await expect(load).toBeDisabled();
    await expect(load).toHaveAttribute('title', 'Set the service account and password, and Test, first');
  } finally {
    await page.request.delete(`/api/pods/${pod.id}`, { headers: { 'X-CSRF-Token': await csrf(page.request) } });
  }
  await page.goto('/reports');
  await page
    .getByRole('row', { name: new RegExp(name) })
    .getByRole('button', { name: 'Delete' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete report' }).click();
  await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
});

test('a report with columns of its own is given a table named after itself', async ({ page }) => {
  await signIn(page, 'admin');
  const name = `E2E custom ${test.info().project.name} ${Date.now().toString(36)}`;
  await page.goto('/reports');
  await page.getByRole('button', { name: '+ Add report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add report' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Catalog path').fill('/Custom/HDL_BO_LKP_VS_SETUPS.xdo');
  // Table opens empty, and is left there: it is named after the report.
  await expect(dialog.getByLabel('Table')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Add report' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  // Named after the report, the way an attribute name is made into a column.
  await expect(row).toContainText('rpt_e2_e_custom_');
  await expect(row).toContainText('Not run yet');

  /* A report in the library is not yet a report any pod runs. The pod is
     given the ones it loads from, so the new one is on no pod until it is
     added to one - which is what Add reports is for, and what the pod's own
     dialog shows afterwards. (A pod that can load is needed to open that
     dialog at all, which is what the seeded one is for: a throwaway pod has
     no password, so its button is blocked - the test above proves that.) */
  await page.goto('/pods');
  await podRow(page, 'ACME-UAT').getByRole('button', { name: 'Choose reports…' }).click();
  const picker = page.getByRole('dialog', { name: /^Reference data/ });
  await expect(picker.getByText(name)).toHaveCount(0);

  /* The one on the toolbar. An empty pod offers a second in the middle of
     the dialog, which is the same button where somebody looking at nothing
     would reach for it. */
  await picker.locator('.cloud-toolbar').getByRole('button', { name: '+ Add reports' }).click();
  const chooser = page.getByRole('dialog', { name: /^Add reports/ });
  await chooser.getByRole('checkbox', { name: `Add ${name} to ACME-UAT` }).check();
  await chooser.getByRole('button', { name: 'Save' }).click();
  await expect(chooser).toBeHidden();
  // Now the pod has it, so its own dialog offers it.
  await expect(picker.getByText(name)).toBeVisible();
  await picker.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();

  await page.goto('/reports');
  await page
    .getByRole('row', { name: new RegExp(name) })
    .getByRole('button', { name: 'Delete' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete report' }).click();
  await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
});
