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
          /* `wcag21a` was missing from this list, and with it the whole of
           what WCAG 2.1 added at level A. One of those is 2.5.3, Label in
           Name - a serious violation that was on every page of the
           console, on the search box in the top bar, while this scan
           said the page was clean.

           `best-practice` is in too, and the gate is every impact rather
           than serious and critical: what it was letting through was a
           broken heading outline and a column of cells belonging to no
           header, neither of which is a WCAG failure and both of which
           are worth knowing about. */
          const axe = new AxeBuilder({ page }).withTags([
            'wcag2a',
            'wcag2aa',
            'wcag21a',
            'wcag21aa',
            'wcag22aa',
            'best-practice',
          ]);
          const { violations } = await axe.analyze();
          // Name the elements too, so a failure says what to fix.
          expect(
            violations.map(
              (v) =>
                `${path}: ${v.id} — ${v.help} — ${v.nodes
                  .slice(0, 3)
                  .map((n) => `${n.target.join(' ')} (${n.any[0]?.message ?? ''})`)
                  .join('; ')}`,
            ),
          ).toEqual([]);
        }

        /* And once with the sidebar hidden. The same sidebar is on every
           page, so this is one scan rather than a second pass over all of
           them - but it is a state nothing used to scan at all, and it was
           broken: a wordmark left in the tab order inside a subtree that
           screen readers had been told was not there. */
        await page.goto(pages[0]![0]);
        await expect(page.getByRole('heading', { name: pages[0]![1], level: 1 })).toBeVisible();
        await page.getByRole('button', { name: 'Hide navigation' }).click();
        await expect(page.locator('.sidebar')).toHaveAttribute('inert', '');
        // `visibility` waits out the fade, so the scan reads the sidebar
        // hidden rather than halfway there and failing on its own contrast.
        await expect
          .poll(() => page.locator('.sidebar').evaluate((el) => getComputedStyle(el).visibility))
          .toBe('hidden');
        const hidden = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        expect(hidden.violations.map((v) => `nav hidden: ${v.id} — ${v.help}`)).toEqual([]);
        await page.getByRole('button', { name: 'Show navigation' }).click();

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

/* ------------------------------------------------- the keyboard's way in
 *
 * Everything below is about reaching the page rather than reading it, which
 * is the half an axe scan cannot see: a scan says the links are named, not
 * that there are twenty of them between Tab and the thing you came for.
 */

test('a keyboard reaches the page past the shell, and knows where it landed', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/workspaces');
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();

  // First in the tab order, and seen only once it has the focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to the page' });
  await expect(skip).toBeFocused();
  // It slides down from off the top, so this waits for it to arrive.
  await expect.poll(async () => (await skip.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(0);

  // And it lands: the next Tab is the page's own first control, not the
  // thirteenth link of the sidebar.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator('#content :focus')).toHaveCount(1);
});

test('moving between pages moves the focus, and says where to a screen reader', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/workspaces');
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();

  /* Nothing reloads in a single-page app, so nothing is announced and the
     focus stays on a link that has been replaced. Both are put right here:
     the content takes the focus, and the page's name is said once. */
  await page.getByRole('link', { name: 'Rule library' }).click();
  await expect(page.getByRole('heading', { name: 'Rule library', level: 1 })).toBeVisible();
  await expect(page.locator('main#content')).toBeFocused();
  await expect(page.locator('[aria-live="polite"]').first()).toHaveText('Rule library');
});

test('every page says which one it is, in the tab and to a screen reader', async ({ page }) => {
  await signIn(page, 'admin');
  // Deepest part first: a tab is read from its left edge, and that is where
  // the one word telling two of them apart has to be.
  for (const [path, title] of [
    ['/overview', 'Overview · charlie'],
    ['/rules', 'Rule library · charlie'],
    ['/pods', 'Pods · charlie'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page).toHaveTitle(title);
  }

  // A page that loads its own name says that, not the route's.
  await page.goto('/workspaces/1?c=1&step=2');
  await expect(page).toHaveTitle(/^PersonName · Worker · /);
});

test('the hidden sidebar is hidden from the keyboard too', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/workspaces');
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Hide navigation' }).click();
  await expect(page.locator('.sidebar')).toHaveAttribute('inert', '');

  // Not reachable by Tab, and not reachable by asking for it either: the
  // wordmark used to take the focus inside a subtree that screen readers
  // had been told was not there.
  const took = await page.evaluate(() => {
    const link = document.querySelector<HTMLElement>('.sidebar .brand-home');
    link?.focus();
    return document.activeElement === link;
  });
  expect(took, 'nothing inside a hidden sidebar can hold the focus').toBe(false);

  // Nor does Tab find its way in.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let press = 0; press < 8; press += 1) {
    await page.keyboard.press('Tab');
    await expect(page.locator('.sidebar :focus')).toHaveCount(0);
  }
});

/* ------------------------------------------------------ accepting an invite
 *
 * The console under test signs in with dev login, not Clerk, so what can be
 * checked here is the half that does not need a Clerk instance: that the page
 * exists outside the session, and that somebody arriving without a ticket is
 * told what to do rather than shown a form they cannot finish. The flow
 * itself is `apps/web/src/pages/AcceptPage.test.tsx`.
 */

test('an invitation link with no ticket says so, and offers the way back', async ({ page }) => {
  await page.context().clearCookies();
  await page.goto('/accept');
  await expect(page.getByRole('heading', { name: 'Set a password' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('invitation');
  // Not a dead end: there is one link, and it goes to sign in.
  await page.getByRole('link', { name: 'Go to sign in' }).click();
  await expect(page).toHaveURL(/\/login$/);
});
