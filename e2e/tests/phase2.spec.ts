/* Phase 2 in the browser: open a workspace, upload Customer Data, work a
 * component through Attributes, Keys, Transform and Review, and see the
 * progress survive a reload and reach another user. Each test works in its
 * own workspace, created and deleted through the API. */

import { expect, test } from '@playwright/test';

import { dropWorkspace, makeWorkspace, signIn, WORKBOOK } from './helpers';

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
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText(`${ws.name}›Core HR›Worker`);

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
    // From the tree: the business-object screen no longer lists the
    // components the tree beside it is already a list of.
    await page.locator('.tree-node', { hasText: 'PersonName' }).click();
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

    // Review: the .dat is built from those rows. Phones show "Step 4 of 8"
    // in place of the stepper, so there it is Next, four times.
    const review = page.locator('.jr-step', { hasText: 'Review' });
    if (await review.isVisible()) await review.click();
    else for (let step = 4; step < 8; step++) await page.getByRole('button', { name: /^Next: / }).click();
    const dat = page.getByLabel('PersonName.dat preview');
    await expect(dat).toContainText('METADATA|PersonName|LegislationCode');
    await expect(dat).toContainText('MERGE|PersonName|GB|GLOBAL|P100023|2024-01-15|Whitfield');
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

test('a component counts the iterators it is given, and they are read back', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=3`);

    // A table of counts: a label, the attribute that decides, the values
    // that move it on, what starts it again - and one that lists no values,
    // which counts every change, and is started again by nothing.
    await page.getByRole('button', { name: 'Add an iterator' }).click();
    const table = page.getByRole('dialog', { name: /Iterators/ });
    await table.getByRole('button', { name: /Add an iterator/ }).click();
    await table.getByLabel('Label for iterator 1').fill('Relationship');
    await table.getByLabel('Attribute for Relationship').selectOption('NameType');
    await table.getByLabel('Values for Relationship').fill('REHIRE, GLB_XFER');
    const starts = table.getByRole('button', { name: 'Starts Relationship again at 1 on' });
    await expect(starts).toContainText('Nothing');
    await starts.click();
    await table.getByRole('checkbox', { name: 'PersonNumber' }).check();
    // The panel stays open across a combination, so it is closed on purpose;
    // that is also when the row is written.
    await page.keyboard.press('Escape');
    await expect(starts).toContainText('PersonNumber');
    await table.getByRole('button', { name: /Add an iterator/ }).click();
    await table.getByLabel('Label for iterator 2').fill('Name');
    await table.getByLabel('Attribute for Name').selectOption('LastName');
    await expect(table.getByText('{Iterator:Relationship}')).toBeVisible();
    await table.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Edit iterators (2)' })).toBeVisible();
    await expect(page.locator('.chip', { hasText: '{Iterator:Name}' })).toContainText('LastName, on every change');
    await expect(page.locator('.chip', { hasText: '{Iterator:Relationship}' }).first()).toContainText(
      'from 1 per PersonNumber',
    );

    // And a source key names one with a chip rather than a remembered token.
    await page.getByRole('button', { name: 'Open source keys editor' }).click();
    const editor = page.getByRole('dialog', { name: 'Source Keys Editor' });
    await editor.getByLabel('Select source key attribute').selectOption('PersonNumber');
    await editor.getByLabel('Value for PersonNumber').fill('{PersonNumber}_');
    await editor.getByRole('button', { name: '{Iterator:Relationship}' }).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await editor.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.chip', { hasText: '{Iterator:Relationship}' }).last()).toContainText(
      '{PersonNumber}_{Iterator:Relationship}',
    );

    // Kept, and read back as typed.
    await page.reload();
    await page.getByRole('button', { name: 'Edit iterators (2)' }).click();
    const again = page.getByRole('dialog', { name: /Iterators/ });
    await expect(again.getByLabel('Values for Relationship')).toHaveValue('REHIRE, GLB_XFER');
    await expect(again.getByRole('button', { name: 'Starts Relationship again at 1 on' })).toContainText(
      'PersonNumber',
    );
    await expect(again.getByLabel('Attribute for Name')).toHaveValue('LastName');
    await expect(again.getByLabel('Values for Name')).toHaveValue('');
    // Nothing ticked is an answer too, and it says what it is rather than
    // being filled in behind the analyst.
    await expect(again.getByRole('button', { name: 'Starts Name again at 1 on' })).toContainText('Nothing');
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
    // Folded, the pane is not a narrow .tree-panel any more: it is replaced
    // by the rail both panes fold to (`lib/RailDock`), which is what the
    // button has to produce for the tree to have gone anywhere.
    await expect(page.locator('.pane-dock.tree-dock')).toBeVisible();
    await expect(page.locator('.tree-panel')).toBeHidden();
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

test('the lookup and transform cells open what is behind them', async ({ page, browser }) => {
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await makeWorkspace(admin);
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=2`);
    await expect(page.getByRole('heading', { name: 'Check the attributes' })).toBeVisible();

    // This pod has loaded no report, so the catalog's lookup is showing and
    // the cell says so rather than passing it off as the instance's.
    const lookup = page.getByRole('button', { name: 'legislation_code' });
    await expect(lookup).toHaveAttribute('title', /has not loaded the lookup report/);
    await lookup.click();

    const values = page.getByRole('dialog', { name: 'Lookup values for LegislationCode' });
    await expect(values).toBeVisible();
    // Nothing loaded reads differently from a lookup that came back with no
    // values, and only this one is the analyst's to fix.
    await expect(values).toContainText('has not loaded the lookup report yet');
    // Nothing to search or page through until a report has run.
    await expect(values.getByRole('table')).toHaveCount(0);
    await expect(values.getByLabel('Search the values of LegislationCode')).toHaveCount(0);
    await values.getByRole('button', { name: 'Close' }).last().click();
    await expect(values).toBeHidden();

    // The transform cell is generated from the type the loader will format
    // by, so it is filled for every typed attribute rather than only where a
    // report happens to have been loaded.
    const chip = page.getByRole('button', { name: 'Formatted as a date, YYYY/MM/DD' });
    await expect(chip).toHaveAttribute('title', 'What loading a DATE value does');
    await chip.click();

    const transform = page.getByRole('dialog', { name: 'Transformation for EffectiveStartDate' });
    await expect(transform).toBeVisible();
    await expect(transform).toContainText('Formatted as a date, YYYY/MM/DD');
    // It names the component the transform runs for, and when.
    await expect(transform).toContainText('Applied while transforming');
    await expect(transform).toContainText('PersonName');
    // With no report loaded there is nothing of the pod's to report beside it.
    await expect(transform).not.toContainText('Its type on the pod is');
    await expect(transform).not.toContainText('User key');
    await transform.getByRole('button', { name: 'Close' }).last().click();
    await expect(transform).toBeHidden();

    // An attribute with neither a lookup nor a transformation offers nothing
    // to open, and says so in both cells rather than leaving them blank.
    const row = page.getByRole('row').filter({ has: page.getByText('MiddleNames', { exact: true }) });
    await expect(row.getByText('–', { exact: true })).toHaveCount(2);
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});
