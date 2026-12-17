/* Phase 1 in the browser: workspaces, pods, users, HDL Library, rules.
 * Every test that creates something uses a name unique to its run, so the
 * three projects can run in parallel against the same stack. */

import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

import { openRule, pickRows, showAllRules, signIn, stageFirstWorkspace } from './helpers';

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
    // The library opens on the question rather than on four hundred rules,
    // so the rows are asked for before they are read.
    await showAllRules(page);
    await expect(page.locator('.rule-row-name', { hasText: 'Person Number Required' })).toBeVisible();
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
    /* The workspace this rule is tried against needs rows to read, and the
       seed ships none: the trial transforms the component first, and a
       transform without a workbook is refused. */
    const staging = await browser.newPage();
    await signIn(staging, 'admin');
    await stageFirstWorkspace(staging);
    await staging.close();
    await signIn(page, 'analyst');
    await page.goto('/rules');
    await page.getByRole('button', { name: '+ New rule' }).click();
    // The header's one action asks how the rule is arriving.
    await page.getByRole('button', { name: 'Write it here' }).click();
    const editor = page.getByRole('dialog', { name: 'New rule' });
    await editor.getByLabel('Rule name').fill(name);
    await editor.getByLabel('SQL').fill('DROP TABLE users');
    await editor.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.locator('.toast.error')).toContainText('SQL rejected');

    // A column every workspace maps, so the rule has rows to read in
    // whichever one the test picks below.
    const sql = 'SELECT line_number FROM "PersonName" WHERE "PersonNumber" IS NULL';
    await editor.getByLabel('SQL').fill(sql);
    // Wait for the replacement to have landed, rather than sending the
    // rejected query a second time: the box is not an `input`, so what it
    // holds is read off the element rather than asserted as a value.
    await expect
      .poll(async () => editor.getByLabel('SQL').evaluate((el: HTMLElement) => el.textContent ?? ''))
      .toContain('PersonNumber');
    await editor.getByRole('button', { name: 'Add rule' }).click();
    /* The library is a list beside a panel: the row says what the rule is,
       and what can be done to it is on the panel, on the rule that is open.
       It used to be a row of five buttons per rule. */
    const panel = await openRule(page, name);
    await expect(panel).toContainText('Draft');
    await panel.getByRole('button', { name: 'Run test' }).click();
    const tried = page.getByRole('dialog', { name: `${name} — test` });
    await pickRows(tried);
    await tried.getByRole('button', { name: 'Test against these rows' }).click();
    await expect(tried).toContainText('Now awaiting approval');
    await tried.getByRole('button', { name: 'Close' }).last().click();
    await expect(panel).toContainText('Awaiting approval');

    const admin = await browser.newPage();
    await signIn(admin, 'admin');
    await admin.goto('/rules');
    const adminPanel = await openRule(admin, name);
    await adminPanel.getByRole('button', { name: 'Approve' }).click();
    const asking = admin.getByRole('dialog');
    await asking.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(adminPanel).toContainText('Approved');

    // Clean up through the API, as an administrator.
    const rules = (await (await admin.request.get('/api/rules')).json()) as Array<{ id: number; name: string }>;
    const id = rules.find((r) => r.name === name)?.id;
    await admin.request.delete(`/api/rules/${id}`, { headers: { 'X-CSRF-Token': await csrfOf(admin) } });
    await admin.close();
  });
});

test.describe('rules as a file', () => {
  /* A library of checks is work, and it used to live in one database. This
   * is the round trip the feature exists for: tick a rule, take the file,
   * and bring it back into a console that does not have it.
   *
   * Driven through the page rather than the API because the two halves it
   * joins are the browser's own - a download link carrying the session
   * cookie, and a file handed to a dialog - and neither is exercised by
   * anything else. */
  test('a rule is exported, changed, and imported again as a draft', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/rules');
    await showAllRules(page);
    // A row of the library's grid: the list used to be a listbox, which put
    // the export tick inside an option and so out of a screen reader's reach.
    const row = page.getByRole('row', { name: /Person Number Required/ }).first();
    await expect(row).toBeVisible();

    // Ticking a rule is not opening it: the bar says what is picked and
    // offers the way out, which asks which file before the browser takes
    // one. The .json is the one another console reads.
    await page.getByRole('checkbox', { name: 'Pick Person Number Required to export' }).check();
    await expect(page.getByText('1 rule picked')).toBeVisible();
    await page.getByRole('button', { name: 'Export rule' }).click();
    const asks = page.getByRole('dialog', { name: 'Export 1 rule' });
    const [taken] = await Promise.all([
      page.waitForEvent('download'),
      asks.getByRole('button', { name: /JSON/ }).click(),
    ]);
    expect(taken.suggestedFilename()).toMatch(/^charlie-rules-1-\d{4}-\d{2}-\d{2}\.json$/);
    const bundle = JSON.parse(await readFile((await taken.path()) ?? '', 'utf8')) as {
      format: string;
      rules: {
        name: string;
        description: string;
        sql: string;
        module: string;
        component: string;
        binds: unknown[];
        severity: string;
        reason: string;
      }[];
    };
    // By name, never by id: the console at the other end has its own.
    expect(bundle.format).toBe('charlie.rules/1');
    const whole = bundle.rules[0];
    expect(whole?.component).toBe('PersonName');
    // And whole: everything somebody typed into the editor is in the file,
    // because a query without its bind variables, or without the reason its
    // findings show, is not a rule that can be used at the other end.
    expect(whole).toMatchObject({
      name: expect.stringContaining('Person Number'),
      scope: 'component',
      module: 'Core HR',
      businessObject: 'Worker',
      sql: expect.stringContaining('SELECT'),
      severity: expect.stringMatching(/error|warning/),
    });
    expect(whole).toHaveProperty('description');
    expect(whole).toHaveProperty('binds');
    expect(whole).toHaveProperty('reason');
    expect(whole).toHaveProperty('includeInDat');

    // The same rule with a different query is a different rule, so it comes
    // in under a name of its own rather than over the top of this one.
    const name = unique('E2E imported');
    const changed = { ...bundle, rules: bundle.rules.map((r) => ({ ...r, name })) };

    // One way in, which asks: written here, or read from a file.
    await page.getByRole('button', { name: '+ New rule' }).click();
    await page.getByRole('button', { name: /Import from a file/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import rules' });
    await dialog.getByLabel('Choose a rule file').setInputFiles({
      name: 'rules.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(changed)),
    });
    await expect(dialog.getByText('New')).toBeVisible();
    // The whole rule is readable before anything is created, and a file of
    // one rule is open already.
    await expect(dialog.getByText('Query')).toBeVisible();
    await expect(dialog.locator('.rule-import-sql')).toContainText('SELECT');
    await expect(dialog.getByText('Reason shown per record')).toBeVisible();
    await dialog.getByRole('button', { name: 'Import 1 rule' }).click();

    // Approved where it came from; a draft here, because nobody here has
    // read it and no test here has passed.
    await expect(page.locator('.toast')).toContainText('imported as a draft');
    const panel = page.getByRole('region', { name: `${name} — rule` });
    await expect(panel).toContainText('Draft');
    await expect(panel).toContainText('PersonName');

    const rules = (await (await page.request.get('/api/rules')).json()) as Array<{ id: number; name: string }>;
    const id = rules.find((r) => r.name === name)?.id;
    await page.request.delete(`/api/rules/${id}`, { headers: { 'X-CSRF-Token': await csrfOf(page) } });
  });
});

test.describe('analyst', () => {
  test('sees only their workspaces and loadable pods, and no admin actions', async ({ page }) => {
    await signIn(page, 'analyst');
    await page.goto('/workspaces');
    await expect(page.getByRole('heading', { name: 'My workspaces' })).toBeVisible();
    /* By name, not by count. `makeWorkspace` puts this same analyst in every
       workspace it builds, so any other test running beside this one is
       entitled to raise the number: a count asserts what the suite is doing
       elsewhere, which is not what this test is about. Both seeded
       workspaces are theirs, and the two belonging to other people are what
       "only theirs" has to exclude. */
    await expect(page.getByText('ACME UAT Migration')).toBeVisible();
    await expect(page.getByText('ACME Prod Cutover')).toBeVisible();
    await expect(page.getByText('Global Payroll Load')).toHaveCount(0);
    await expect(page.getByText('Stark Sandbox')).toHaveCount(0);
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
