/* Phase 1 in the browser: workspaces, pods, users, HDL Library, rules.
 * Every test that creates something uses a name unique to its run, so the
 * three projects can run in parallel against the same stack. */

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './helpers';

const unique = (label: string) => `${label} ${test.info().project.name} ${Date.now().toString(36)}`;

async function csrfOf(page: Page): Promise<string> {
  const me = await page.request.get('/api/me');
  return ((await me.json()) as { csrfToken: string }).csrfToken;
}

test.describe('administrator', () => {
  test('sees the seeded data on every Phase 1 page', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/overview');
    await expect(page.locator('.stat-card').first()).toContainText('Workspaces');

    await page.goto('/workspaces');
    await expect(page.getByText('ACME UAT Migration')).toBeVisible();
    await page.goto('/pods');
    await expect(page.locator('.pod-name', { hasText: 'ACME-UAT' })).toBeVisible();
    await page.goto('/users');
    await expect(page.getByRole('cell', { name: /acme\.customer/ })).toBeVisible();
    await page.goto('/hdl-library');
    await expect(
      page.getByRole('navigation', { name: 'Modules and business objects' }).getByText('Core HR'),
    ).toBeVisible();
    await page.goto('/rules');
    await expect(page.getByText('Person Number Required')).toBeVisible();
  });

  test('creates a workspace with the wizard, then deletes it', async ({ page }) => {
    const name = unique('E2E workspace');
    await signIn(page, 'admin');
    await page.goto('/workspaces');
    await page.getByRole('button', { name: '+ New workspace' }).click();
    const dialog = page.getByRole('dialog', { name: 'New HDL workspace' });
    await dialog.getByLabel('Workspace name').fill(name);
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('checkbox', { name: 'All of Worker' }).check();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.locator('.summary-row', { hasText: 'HDL structure' })).toContainText('6 components');
    await dialog.getByRole('button', { name: 'Create workspace' }).click();

    await expect(page).toHaveURL(/\/workspaces\/\d+$/);
    await expect(page.locator('.toast')).toContainText(`Workspace "${name}" created`);

    await page.goto('/workspaces');
    const row = page.locator('.row-item', { hasText: name });
    await expect(row).toContainText('6 components');
    await row.getByRole('button', { name: 'Delete' }).click();
    await page
      .getByRole('dialog', { name: 'Delete workspace' })
      .getByRole('button', { name: 'Delete workspace' })
      .click();
    await expect(page.locator('.row-item', { hasText: name })).toHaveCount(0);
  });

  test('adds and removes a module in the HDL Library', async ({ page }) => {
    const name = unique('E2E module');
    await signIn(page, 'admin');
    await page.goto('/hdl-library');
    const side = page.getByRole('navigation', { name: 'Modules and business objects' });
    const details = page.getByRole('complementary', { name: 'Details' });

    await side.getByRole('button', { name: 'New module' }).click();
    await page.getByLabel('Module name').fill(name);
    await page.getByRole('dialog').getByRole('button', { name: 'Add module' }).click();

    // A module is a thing you choose, so it explains itself before anything
    // under it exists - which is also where its name and its deletion live.
    await side.getByText(name).click();
    await expect(details).toContainText('Module');
    await expect(page.getByRole('region', { name: `What is in ${name}` })).toContainText('has no business objects yet');

    await details.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(side.getByText(name)).toHaveCount(0);
  });

  test('draws a sub-component inside its parent on the map', async ({ page }) => {
    // Oracle's Worker is a hierarchy: a Work Relationship holds Work Terms,
    // which hold an Assignment. The map is meant to be that shape.
    await signIn(page, 'admin');
    await page.goto('/hdl-library');
    await page.getByRole('navigation', { name: 'Modules and business objects' }).getByText('Worker').click();

    const map = page.getByLabel('Worker as a map of its components');
    await expect(map.getByText('Work Terms')).toBeVisible();
    await expect(map.getByText('Assignment')).toBeVisible();

    // A node names where it sits, so the drawing is readable without sight
    // of it - and the panel says the same thing in full.
    await expect(map.getByLabel(/Assignment, component inside Work Terms/)).toBeVisible();
    await map.getByText('Assignment').click();
    const details = page.getByRole('complementary', { name: 'Details' });
    await expect(details).toContainText('Sits inside');
    await expect(details).toContainText('Work Terms');
    await expect(details.getByRole('button', { name: /Move out of Work Terms/ })).toBeEnabled();
  });

  test('refuses to delete a component that is still in use', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/hdl-library');
    await page.getByRole('navigation', { name: 'Modules and business objects' }).getByText('Worker').click();
    await page.getByLabel('Worker as a map of its components').getByText('PersonName').click();
    await page.getByRole('complementary', { name: 'Details' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.toast.error')).toContainText('PersonName is still used by');
  });
});

test.describe('rules workflow', () => {
  test('an analyst drafts and tests a rule; an administrator approves it', async ({ page, browser }) => {
    const name = unique('E2E rule');
    await signIn(page, 'analyst');
    await page.goto('/rules');
    await page.getByRole('button', { name: '+ New rule' }).click();
    const editor = page.getByRole('dialog', { name: 'New rule' });
    await editor.getByLabel('Rule name').fill(name);
    await editor.getByLabel('SQL').fill('DROP TABLE users');
    await editor.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.locator('.toast.error')).toContainText('SQL rejected');

    await editor.getByLabel('SQL').fill('SELECT line_number FROM "PersonName" WHERE "FirstName" IS NULL');
    await editor.getByRole('button', { name: 'Add rule' }).click();
    const row = page.locator('.row-item', { hasText: name });
    await expect(row).toContainText('Draft');

    await row.getByRole('button', { name: 'Test' }).click();
    await expect(page.getByRole('dialog')).toContainText('Now awaiting approval');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
    await expect(row).toContainText('Configured');

    const admin = await browser.newPage();
    await signIn(admin, 'admin');
    await admin.goto('/rules');
    const adminRow = admin.locator('.row-item', { hasText: name });
    await adminRow.getByRole('button', { name: 'Approve' }).click();
    await expect(adminRow).toContainText('Approved');

    // Clean up through the API, as an administrator.
    const rules = (await (await admin.request.get('/api/rules')).json()) as Array<{ id: number; name: string }>;
    const id = rules.find((r) => r.name === name)?.id;
    await admin.request.delete(`/api/rules/${id}`, { headers: { 'X-CSRF-Token': await csrfOf(admin) } });
    await admin.close();
  });
});

test.describe('analyst', () => {
  test('sees only their workspaces and loadable pods, and no admin actions', async ({ page }) => {
    await signIn(page, 'analyst');
    await page.goto('/workspaces');
    await expect(page.getByRole('heading', { name: 'My workspaces' })).toBeVisible();
    await expect(page.locator('.row-item')).toHaveCount(2);
    await expect(page.getByRole('button', { name: '+ New workspace' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

    await page.goto('/pods');
    await expect(page.locator('.pod-name')).toHaveText(['ACME-UAT']);
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  });

  test('cannot call admin endpoints directly', async ({ page }) => {
    const csrf = await signIn(page, 'analyst');
    const headers = { 'X-CSRF-Token': csrf };
    expect((await page.request.post('/api/pods', { data: { name: 'X-1', customer: 'x' }, headers })).status()).toBe(
      403,
    );
    expect((await page.request.get('/api/users')).status()).toBe(403);
    expect((await page.request.post('/api/catalog/modules', { data: { name: 'x' }, headers })).status()).toBe(403);
  });
});
