/* The shell across every page, both themes, with an accessibility scan. */

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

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
          await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

          let axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
          // Known light-theme issue kept deliberately to match the mockup:
          // --text-tertiary is 3.2:1 on white (PRODUCTION_PLAN.md §B2.2).
          // Dark must pass contrast in full.
          if (theme === 'light') axe = axe.disableRules(['color-contrast']);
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

test('the theme choice is stored on the server and survives a new session', async ({ browser }, testInfo) => {
  // Writes the analyst's stored preference: run it in one project only.
  test.skip(testInfo.project.name !== 'desktop', 'mutates shared account state');
  const first = await browser.newPage();
  const csrf = await signIn(first, 'analyst');
  await setTheme(first, csrf, null);
  await first.goto('/workspaces');
  const toggle = first.getByRole('button', { name: /Switch to (dark|light) theme/ });
  // With no stored preference there is no attribute; the toggle sets one.
  await expect(first.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  await toggle.click();
  await expect(first.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/);
  const chosen = await first.locator('html').getAttribute('data-theme');

  const second = await browser.newPage();
  await signIn(second, 'analyst');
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
