/* Phase 3 in the browser: Validate and Run rules on real rows, the results
 * and past runs, Run history, the library's Test in the sandbox, and the AI
 * assistant page. Each journey test prepares its own workspace through the
 * API (upload, keys, transform) and deletes it afterwards. */

import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import {
  csrf,
  dropWorkspace,
  makeWorkspace,
  openRule,
  pickRows,
  signIn,
  stageFirstWorkspace,
  WORKBOOK,
  type Made,
} from './helpers';

/** Customer Data uploaded, PersonName keyed and transformed, and (optionally)
 *  every rule that fits PersonName attached. */
async function readyToValidate(admin: Page, withRules: boolean): Promise<Made> {
  const ws = await makeWorkspace(admin);
  const token = await csrf(admin.request);
  const base = `/api/workspaces/${ws.id}`;
  const upload = await admin.request.post(`${base}/business-objects/${ws.worker}/workbook`, {
    headers: { 'X-CSRF-Token': token },
    multipart: {
      file: {
        name: 'Worker_customer_data.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: readFileSync(WORKBOOK),
      },
    },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const keys = await admin.request.patch(`${base}/components/${ws.personName}/progress`, {
    headers: { 'X-CSRF-Token': token },
    data: { sourceKeys: [{ key: 'PersonNumber', value: 'P{PersonNumber}' }] },
  });
  expect(keys.status()).toBe(200);
  const transform = await admin.request.post(`${base}/components/${ws.personName}/transform`, {
    headers: { 'X-CSRF-Token': token },
  });
  expect(transform.status(), await transform.text()).toBe(200);
  if (withRules) {
    const available = (await (
      await admin.request.get(`${base}/components/${ws.personName}/rules/available`)
    ).json()) as number[];
    const attach = await admin.request.post(`${base}/components/${ws.personName}/rules`, {
      headers: { 'X-CSRF-Token': token },
      data: { ruleIds: available },
    });
    expect(attach.status(), await attach.text()).toBe(201);
  }
  return ws;
}

test('an analyst validates a component, reads the results and finds the run again', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await readyToValidate(admin, true);
  try {
    await signIn(page, 'analyst');
    // Step 7: Validate. Step 8 is Review, which is where the .dat is read.
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=7`);
    await expect(page.locator('.jr-blocked')).toHaveCount(0);

    // Validate: the run opens in a dialog with every check listed.
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    const results = page.getByRole('dialog', { name: /^Validation results #\d+ · PersonName$/ });
    await expect(results).toBeVisible();
    await expect(results.getByRole('status')).toContainText('6 records checked by user');
    // Every fitting rule is attached, so the attached common rule checks the
    // user keys and the built-in check of the same kind stands aside.
    await expect(results).toContainText('Key attributes must be unique');
    await expect(results).not.toContainText('User keys are unique');
    await expect(results).toContainText('Dates and numbers are readable');
    // The legislation rule reads reference data the pod hasn't supplied yet,
    // so it is skipped - and the results group the checks by the kind of
    // validation they report under, so why is one click in.
    const legislation = results.getByRole('row', { name: /Legislation Code Must Exist/ });
    await expect(legislation).toContainText('Skipped');
    await legislation.getByRole('button', { name: /^Show the checks in / }).click();
    await expect(results).toContainText("reference data from the pod isn't loaded yet");
    const title = (await results.getByRole('heading').textContent()) ?? '';
    const runId = /#(\d+)/.exec(title)![1]!;

    // Whatever failed opens onto its flagged records.
    const failed = results.locator('.run-check', { has: page.locator('.pill', { hasText: 'Failed' }) });
    if (await failed.count()) {
      await failed
        .first()
        .getByRole('button', { name: /^Show \d+ records?$/ })
        .click();
      await expect(failed.first().getByRole('region', { name: /^Records flagged by / })).toBeVisible();
    }
    await results.getByRole('button', { name: 'Close' }).last().click();
    await expect(results).toBeHidden();

    // Run rules records a second run; Past runs lists both, newest first.
    await page.getByRole('button', { name: 'Run rules' }).click();
    const rulesRun = page.getByRole('dialog', { name: /^Rule run #\d+ · PersonName$/ });
    await expect(rulesRun).toBeVisible();
    await rulesRun.getByRole('button', { name: 'Close' }).last().click();
    await page.getByRole('button', { name: 'Past runs' }).click();
    const past = page.getByRole('dialog', { name: 'Past runs — PersonName' });
    await expect(past.getByRole('row')).toHaveCount(3); // header + 2 runs
    await expect(past.getByRole('row').nth(1)).toContainText('Run rules');
    await past.getByRole('button', { name: `Detail of run #${runId}` }).click();
    await expect(page.getByRole('dialog', { name: new RegExp(`Validation results #${runId}`) })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Run history has it too, for the analyst and the administrator.
    await page.goto('/runs');
    await expect(page.getByRole('heading', { name: 'Run history', level: 1 })).toBeVisible();
    const row = page.getByRole('row', { name: new RegExp(`#${runId}\\b`) });
    await expect(row).toContainText(ws.name);
    await row.getByRole('button', { name: `Detail of run #${runId}` }).click();
    await expect(page.getByRole('dialog', { name: new RegExp(`#${runId} · PersonName`) })).toBeVisible();
    await admin.goto('/runs');
    await expect(admin.getByRole('row', { name: new RegExp(`#${runId}\\b`) })).toContainText('user');
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test('a passing validation marks the component, and transforming again clears it', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const admin = await browser.newPage();
  await signIn(admin, 'admin');
  const ws = await readyToValidate(admin, false); // no rules: the HDL checks only
  try {
    await signIn(page, 'analyst');
    await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=7`);
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    const results = page.getByRole('dialog', { name: /^Validation results/ });
    await expect(results.getByRole('status')).toContainText(/Validation successful|Needs attention/);
    const passed = (await results.getByRole('status').textContent())!.includes('Validation successful');
    await page.keyboard.press('Escape');
    if (passed) {
      await expect(page.getByRole('button', { name: '✓ Validated · view results' })).toBeVisible();
      await expect(page.locator('.jr-step', { hasText: 'Validate' })).toHaveClass(/is-done/);
      // New rows mean the validated ones are gone.
      await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=4`);
      await page.getByRole('button', { name: 'Transform again' }).click();
      await expect(page.locator('.toast')).toContainText('Transformed');
      await page.goto(`/workspaces/${ws.id}?c=${ws.personName}&step=7`);
      // The mark is gone and the step is waiting again. "Validate again",
      // not "Validate": the component has been through a run, and the
      // button says so rather than pretending this is the first.
      await expect(page.locator('.jr-step', { hasText: 'Validate' })).not.toHaveClass(/is-done/);
      await expect(page.getByRole('button', { name: 'Validate again', exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: /^Validate( again)?$/ })).toBeVisible();
    }
  } finally {
    await dropWorkspace(admin, ws.id);
    await admin.close();
  }
});

test("the library's Test runs the SQL, so a wrong column is caught before approval", async ({ page, browser }) => {
  // As phase1's: the trial reads a workspace's staged rows, and the seed
  // ships none.
  const staging = await browser.newPage();
  await signIn(staging, 'admin');
  await stageFirstWorkspace(staging);
  await staging.close();
  await signIn(page, 'analyst');
  await page.goto('/rules');
  const name = `E2E typo ${test.info().project.name} ${Date.now().toString(36)}`;
  await page.getByRole('button', { name: '+ New rule' }).click();
  // The header's one action asks how the rule is arriving.
  await page.getByRole('button', { name: 'Write it here' }).click();
  const editor = page.getByRole('dialog', { name: 'New rule' });
  // Nobody has turned on what the editor may offer (the AI assistant page's
  // two switches, both off until an administrator throws them), and without
  // an API key the assistant is off anyway. So there is only the SQL box.
  await expect(editor.getByRole('button', { name: 'Describe it' })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Copy prompt' })).toHaveCount(0);
  await editor.getByLabel('Rule name').fill(name);
  await editor.getByLabel('Component', { exact: true }).selectOption({ label: 'PersonName (mandatory)' });
  // The column is `"LastName"`, and PostgreSQL folds the unquoted `lastname`
  // to something the table has not got: the check says which spelling it is
  // rather than letting the rule through to fail in a run.
  await editor.getByLabel('SQL').fill('SELECT line_number FROM "PersonName" WHERE lastname IS NULL');
  // Typing in the SQL box offers what can come next; close that before
  // reaching for a button behind it.
  await page.keyboard.press('Escape');
  await editor.getByRole('button', { name: 'Test SQL' }).click();
  const check = page.getByRole('dialog', { name: /Test the SQL/ });
  await expect(check).toContainText('lastname is spelt "LastName"');
  await check.getByRole('button', { name: 'Close' }).last().click();
  await expect(check).toBeHidden();
  await editor.getByRole('button', { name: 'Show tables' }).click();
  // The columns as a rule has to write them, quotes and all.
  await expect(page.getByRole('dialog', { name: /^Columns/ })).toContainText('"PersonNumber"');
  await page
    .getByRole('dialog', { name: /^Columns/ })
    .getByRole('button', { name: 'Close' })
    .last()
    .click();
  await editor.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.locator('.toast')).toContainText(`Added "${name}" as a draft`);

  // The library is a list beside a panel: what can be done to a rule is on
  // the right, on the rule that is open.
  const panel = await openRule(page, name);
  await panel.getByRole('button', { name: 'Run test' }).click();
  const result = page.getByRole('dialog', { name: `${name} — test` });
  await pickRows(result);
  await result.getByRole('button', { name: 'Test against these rows' }).click();
  await expect(result).toContainText('Did not pass');
  await expect(result).toContainText("It doesn't run");
  await result.getByRole('button', { name: 'Close' }).last().click();

  // Tidy up.
  await panel.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await expect(page.locator('.rule-item', { hasText: name })).toHaveCount(0);
});

test('the AI assistant page says what it needs, and only administrators see it', async ({ page, browser }) => {
  await signIn(page, 'admin');
  await page.goto('/ai');
  await expect(page.getByRole('heading', { name: 'AI assistant', level: 1 })).toBeVisible();
  // The library says what it needs in the API key card now, and the models
  // live in the one table on the page. The key belongs to the model, so the
  // card points at the active model rather than at the server's .env.
  await expect(page.getByText('Set one on the active model')).toBeVisible();
  const models = page.getByRole('table');

  /* Nothing is seeded: a console used to open with three models nobody
     there had added, and `a0021_drop_seeded_models` took them away. So the
     models this test reads are the ones it adds.

     It cannot take both away again: the active model is never deletable,
     because deleting it would turn the assistant off without saying so. So
     the end of this test makes the throwaway one active and deletes
     everything that is not - which clears up after the run before it too. */
  const run = `${test.info().project.name}-${Date.now().toString(36)}`;
  const author = `E2E author ${run}`;
  const quick = `E2E quick ${run}`;

  const add = async (name: string, modelId: string) => {
    await page.getByRole('button', { name: '+ Add model' }).click();
    const form = page.getByRole('dialog', { name: 'Add model' });
    await form.getByLabel('Name').fill(name);
    await form.getByLabel('Model id').fill(modelId);
    await form.getByRole('button', { name: 'Add model' }).click();
    await expect(form).toBeHidden();
  };
  /* The id carries the stamp too: a model id is unique in the library, and
     the run before this one leaves its active model behind (below). What
     the id has to be is only its first word - a `claude-haiku-...` takes no
     effort setting and everything else does. */
  await add(author, `claude-opus-5-e2e-${run}`);
  await add(quick, `claude-haiku-5-5-e2e-${run}`);

  await expect(models).toContainText('claude-opus-5');
  const row = models.getByRole('row', { name: new RegExp(author) });
  const use = row.getByRole('button', { name: `Use ${author}` });
  if (await use.count()) await use.click();
  await expect(row).toContainText('Active');

  // Haiku takes no effort setting; Opus does.
  await expect(models.getByLabel(`Effort for ${quick}`)).toHaveCount(0);
  await models.getByLabel(`Effort for ${author}`).selectOption('high');
  await expect(page.locator('.toast')).toContainText('Effort set to high');

  // Clear up: the throwaway becomes the active one, and everything that is
  // not active goes.
  await models
    .getByRole('row', { name: new RegExp(quick) })
    .getByRole('button', { name: `Use ${quick}` })
    .click();
  await expect(models.getByRole('row', { name: new RegExp(quick) })).toContainText('Active');
  for (;;) {
    const remove = models.getByRole('button', { name: 'Delete' }).and(page.locator(':not([disabled])')).first();
    if (!(await remove.count())) break;
    await remove.click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Delete/ })
      .last()
      .click();
    await expect(page.locator('.toast')).toBeVisible();
    await page.waitForTimeout(250);
  }
  await expect(models.getByRole('row', { name: new RegExp(author) })).toHaveCount(0);

  const analyst = await browser.newPage();
  await signIn(analyst, 'analyst');
  await analyst.goto('/ai');
  await expect(analyst).toHaveURL(/\/workspaces$/);
  await analyst.close();
});

test('a rule compares against a named value, picked from the brace that holds it', async ({ page }) => {
  // The value the rule looks for is a parameter of it, not part of it: it
  // is configured on the rule in the library, every workspace the rule runs
  // in reads that one value, and changing it never touches the approved SQL.
  // That is what replaced a pod's miscellaneous setup.
  await signIn(page, 'analyst');
  await page.goto('/rules');
  const name = `E2E bind ${test.info().project.name} ${Date.now().toString(36)}`;
  await page.getByRole('button', { name: '+ New rule' }).click();
  // The header's one action asks how the rule is arriving.
  await page.getByRole('button', { name: 'Write it here' }).click();
  const editor = page.getByRole('dialog', { name: 'New rule' });
  await editor.getByLabel('Rule name').fill(name);
  await editor.getByLabel('Component', { exact: true }).selectOption({ label: 'PersonName (mandatory)' });

  // Typing `{` does not type a brace: every brace in a rule stands for
  // something, so it offers what. The table is there before any variable is.
  await editor.getByLabel('SQL').click();
  await page.keyboard.type('select line_number from ');
  await page.keyboard.press('{');
  await expect(page.getByRole('listbox', { name: 'What this brace stands for' })).toBeVisible();
  await page.getByRole('option', { name: /\{component\}/ }).click();

  // The name somebody reaches for may not exist yet, and leaving the box to
  // go and make it is how a thought gets lost.
  await page.keyboard.type(' where "LastName" in (');
  await page.keyboard.press('{');
  await page.getByRole('option', { name: /New bind variable/ }).click();
  const binds = page.getByRole('dialog', { name: 'Bind variables' });
  await binds.getByLabel('Bind variable 1 name').fill('BlankNames');
  await binds.getByLabel('Bind variable 1 description').fill('The last names this customer treats as missing');
  await binds.getByLabel('Bind variable 1 reads as').selectOption('list');
  await binds.getByLabel('Bind variable 1 value').fill('UNKNOWN, N/A');
  await binds.getByRole('button', { name: 'Done' }).click();
  await expect(binds).toBeHidden();

  // And now the brace offers it, and what goes in is a chip - the same
  // object the wildcard is, for the same reason.
  await editor.getByLabel('SQL').click();
  await page.keyboard.press('End');
  await page.keyboard.press('{');
  await page.getByRole('option', { name: /\{BlankNames\}/ }).click();
  await page.keyboard.type(')');
  await expect(editor.locator('.sql-chip')).toHaveText(['{component}', '{BlankNames}']);

  await editor.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.locator('.toast')).toContainText(`Added "${name}" as a draft`);

  // What the rule says it compares against, where somebody asks what they
  // would have to change for the next customer.
  await openRule(page, name);
  const details = page.getByRole('tabpanel');
  await expect(details).toContainText(/values it compares against/i);
  await expect(details).toContainText('UNKNOWN, N/A');

  // Tidy up.
  const panel = page.locator('.rule-detail');
  await panel.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await expect(page.locator('.rule-item', { hasText: name })).toHaveCount(0);
});
