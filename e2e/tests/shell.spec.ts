/* The shell across every page, both themes, with an accessibility scan. */

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { setTheme, signIn, watchConsole } from './helpers';

const ADMIN_PAGES = [
  ['/overview', 'Overview'],
  ['/workspaces', 'Workspaces'],
  ['/runs', 'Run history'],
  ['/audit', 'Audit'],
  ['/logs', 'Logs'],
  ['/rules', 'Rule library'],
  ['/reports', 'Report Library'],
  ['/hdl-library', 'HDL Library'],
  ['/pods', 'Pods'],
  ['/users', 'Users'],
  ['/ai', 'AI assistant'],
  // An opened workspace: the business-object screen, and a component's journey.
  ['/workspaces/1', 'Worker'],
  ['/workspaces/1?c=1&step=2', 'PersonName'],
] as const;

// Every role's own pages get the same scan (Phase 6 accessibility pass).
const ROLE_PAGES = [
  ['admin', ADMIN_PAGES],
  [
    'analyst',
    [
      ['/workspaces', 'My workspaces'],
      ['/runs', 'Run history'],
      ['/audit', 'Audit'],
      ['/logs', 'Logs'],
      ['/rules', 'Rule library'],
      ['/reports', 'Report Library'],
    ],
  ],
  // The dashboard's heading is its verdict on the customer's loads, not a title.
  ['customer', [['/dashboard', /load/i]]],
] as const;

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    // Projects run in parallel and share the one admin account, so this never
    // stores a preference: it clears it and lets the (emulated) OS choose.
    for (const [role, pages] of ROLE_PAGES) {
      test(`every ${role} page renders, is accessible and logs no errors`, async ({ page }) => {
        const csrf = await signIn(page, role);
        await setTheme(page, csrf, null);
        await page.emulateMedia({ colorScheme: theme });
        const clean = watchConsole(page);

        for (const [path, heading] of pages) {
          await page.goto(path);
          const scheme = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
          expect(scheme).toBe(theme);
          await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
          // Scan the settled page: mid-fade (the 0.25s page-enter animation)
          // every colour is blended toward the background and fails contrast.
          //
          // Settled means "no longer animating", which is not the same as
          // finished. A page whose data arrives mid-fade is replaced, and
          // replacing the element cancels its animation - a cancelled one
          // rejects `finished` with AbortError rather than resolving, which
          // used to fail the scan before it had looked at anything. The new
          // element then starts a fade of its own, so settling is repeated
          // until nothing is running.
          await page.evaluate(async () => {
            for (let round = 0; round < 5; round += 1) {
              const running = document.getAnimations();
              if (running.length === 0) return;
              await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
            }
          });

          // Both themes are held to contrast in full. Light used to be
          // excused here for the mockup's --text-tertiary at 3.2:1 on white;
          // §B2.2 moved that grey off the mockup's and the excuse outlived
          // it, which is how light's three status colours went on failing on
          // their own soft tints (3.63:1, 3.84:1, 3.91:1) with the scan that
          // would have said so turned off.
          const axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
          const { violations } = await axe.analyze();
          const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
          // Name the elements too, so a failure says what to fix.
          expect(
            serious.map(
              (v) =>
                `${path}: ${v.id} — ${v.help} — ${v.nodes
                  .slice(0, 3)
                  .map((n) => `${n.target.join(' ')} (${n.any[0]?.message ?? ''})`)
                  .join('; ')}`,
            ),
          ).toEqual([]);
        }
        clean();
      });
    }
  });
}

/* This test's own analyst, because it is the one test here that stores a
   theme instead of clearing it. The sweeps above sign in as `user` and expect
   the emulated OS to decide; sharing the account meant a sweep asking for
   light found the dark this test had just chosen, two tests apart and only on
   the project this one runs in. `john.doe` is seeded and nothing else signs
   in as them. */
const THEME_ACCOUNT = 'john.doe';

async function signInAs(page: Page, username: string): Promise<string> {
  const response = await page.request.post('/api/auth/dev-login', { data: { username } });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { csrfToken: string }).csrfToken;
}

test('the theme choice is stored on the server and survives a new session', async ({ browser }, testInfo) => {
  // One project only: three of these would race each other over the account.
  test.skip(testInfo.project.name !== 'desktop', 'stores a preference on one account');
  const first = await browser.newPage();
  const csrf = await signInAs(first, THEME_ACCOUNT);
  await setTheme(first, csrf, null);
  await first.goto('/workspaces');
  const toggle = first.getByRole('button', { name: /Switch to (dark|light) theme/ });
  // With no stored preference there is no attribute; the toggle sets one.
  await expect(first.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  await toggle.click();
  await expect(first.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/);
  const chosen = await first.locator('html').getAttribute('data-theme');

  const second = await browser.newPage();
  await signInAs(second, THEME_ACCOUNT);
  await second.goto('/workspaces');
  await expect(second.locator('html')).toHaveAttribute('data-theme', chosen!);

  await setTheme(first, csrf, null);
  await first.close();
  await second.close();
});

test('breadcrumb follows deep links', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/logs/42');
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText(/Logs\s*›\s*Upload #42/);
});

/* The wordmark in the corner is the way back out of anywhere. */
test('the wordmark goes to the home page this role was given', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/logs/42');
  await page.getByRole('link', { name: 'charlie home' }).click();
  await expect(page).toHaveURL(/\/overview$/);
});

test('unknown paths say so inside the shell', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/no-such-page');
  await expect(page.getByText('Nothing lives at')).toBeVisible();
});

test('the page never scrolls sideways', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/overview');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

/* The keyboard, in a browser that has one: the three layers and the line
   between them. The unit tests pin down what fires and what must not; this
   is the console answering a real key press. */
test('the keyboard: ? says what there is, g says where to go, and the case says whose', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one keyboard is enough');
  await signIn(page, 'admin');
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();

  const sheet = page.getByRole('note', { name: 'Keyboard shortcuts' });
  await page.keyboard.press('?');
  await expect(sheet).toContainText('Go to a page');
  await expect(sheet).toContainText('Rule library');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // g on its own is a question. The card answers it; the letter after it goes.
  await page.keyboard.press('g');
  await expect(page.getByRole('note', { name: 'Go to a page' })).toBeVisible();
  await page.keyboard.press('r');
  await expect(page).toHaveURL(/\/runs$/);

  // On the Logs page, lowercase is the page's and the capital is the shell's.
  await page.goto('/logs');
  await expect(page.getByRole('heading', { name: 'Logs', level: 1 })).toBeVisible();
  await page.keyboard.press('e');
  await expect(page.getByRole('button', { name: /Errors only/ })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+N');
  await expect(page.locator('.shell')).toHaveClass(/nav-collapsed/);
  await page.keyboard.press('Shift+N');
  await expect(page.locator('.shell')).not.toHaveClass(/nav-collapsed/);

  // And from the filter box, the page's keys are letters again.
  await page.keyboard.press('/');
  const filter = page.getByLabel('Filter the calls');
  await expect(filter).toBeFocused();
  await page.keyboard.type('worker');
  await expect(filter).toHaveValue('worker');
});

test('the sidebar opens the whole keyboard, for anyone who has not pressed ?', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one keyboard is enough');
  await signIn(page, 'admin');
  await page.goto('/rules');
  await expect(page.getByRole('heading', { name: 'Rule library', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  // This page, from the page itself, named as the page you are on.
  await expect(sheet).toContainText('On Rule library, right now');
  await expect(sheet).toContainText('Search the rules');
  // And the pages you are not on, which the card you press ? for cannot say.
  await expect(sheet).toContainText('Upload the business object’s workbook');
  await expect(sheet).toContainText('Filter the calls');

  // It is a dialog, so it stays to be read and read against.
  await page.keyboard.press('n');
  await expect(sheet).toBeVisible();

  const axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
  const { violations } = await axe.analyze();
  expect(
    violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id} — ${v.help} — ${v.nodes.map((n) => n.target.join(' ')).join('; ')}`),
  ).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});
