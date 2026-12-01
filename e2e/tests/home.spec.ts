/* The product page at `/`, which is one band of stops read sideways.
 *
 * What is worth holding on to is not the motion but what it must never cost:
 * the page has to read with the motion turned off, the track has to be
 * reachable without a wheel, and the one thing on it you can touch has to do
 * what it says. */

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './helpers';

/** The page is behind `/api/me`: until that answers, `/` is the opening, and
 *  a test that goes looking for a stop before then finds nothing. */
async function landed(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('charlie');
  // The opening plays over the page for a couple of seconds. It takes no
  // clicks, but a test that starts poking before it has gone is testing the
  // opening.
  const boot = page.locator('[data-boot]');
  if (await boot.count()) await expect(boot).toBeHidden({ timeout: 8000 });
  await page.waitForTimeout(300);
}

/** Where in the scroll a stop sits. The band is pinned at the top of the page
 *  and dragged sideways by exactly the distance it overflows, so a stop's
 *  offset along the band is its offset down the scroll. */
async function goToStop(page: Page, id: string) {
  await page.evaluate((sel) => {
    const stop = document.querySelector(sel) as HTMLElement;
    window.scrollTo({ top: stop.offsetLeft, behavior: 'instant' as ScrollBehavior });
  }, id);
  await page.waitForTimeout(1400);
}

test('reads in full with reduced motion, and never goes sideways', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await landed(page);

  // Nothing waiting at opacity 0 for a scroll that will never come.
  const faded = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll('.stop h2, .stop p, .held, .kept li')).filter(
        (el) => Number(getComputedStyle(el).opacity) < 0.99,
      ).length,
  );
  expect(faded).toBe(0);

  // The band stays a column, so the page reads downward like any other
  // document, and the opening is never in it at all.
  await expect(page.locator('[data-band]')).not.toHaveClass(/is-across/);
  await expect(page.locator('[data-boot]')).toHaveCount(0);
});

test('the key the page builds is the key the transform would build', async ({ page }) => {
  await landed(page);
  await goToStop(page, '#keys');

  // A person number on its own gives one worker's two work relationships the
  // same key twice, which is the whole reason a component counts anything.
  const keys = page.locator('[data-keys-out] span');
  await expect(keys.nth(0)).toHaveText('P100294');
  await expect(keys.nth(1)).toHaveText('P100294');

  // `force`, because the track is still easing under the chip and Playwright
  // will not click a target it considers to be moving.
  await page.locator('[data-chip="iter"]').click({ force: true });
  await expect(keys.nth(0)).toHaveText('P100294_1');
  await expect(keys.nth(1)).toHaveText('P100294_2');
  await expect(page.locator('[data-slot] .chip')).toHaveCount(2);
});

test('the track runs sideways, and the strip says where you are', async ({ page }) => {
  await landed(page);
  const where = () => page.locator('[data-band]').evaluate((el) => el.getBoundingClientRect().left);
  const start = await where();

  await goToStop(page, '#rules');
  expect(await where()).toBeLessThan(start - 400);
  await expect(page.locator('[data-at]')).toContainText('the rules');
});

test('the row arrives at the pod', async ({ page }) => {
  await landed(page);
  const stations = page.locator('[data-station]');
  const at = async (where: number) => {
    await page.evaluate((f) => {
      const stop = document.querySelector('#route') as HTMLElement;
      window.scrollTo({
        top: stop.offsetLeft - window.innerWidth * 0.55 + stop.offsetWidth * f,
        behavior: 'instant' as ScrollBehavior,
      });
    }, where);
    await page.waitForTimeout(1300);
  };

  // The route is scrubbed by the track, so the row is at the first station as
  // the stop arrives and at the last as it leaves.
  await at(0);
  await expect(stations.first()).toHaveClass(/is-on/);
  await at(1);
  await expect(stations.last()).toHaveClass(/is-on/);
});

test('the arrow keys walk the track', async ({ page }) => {
  await landed(page);
  const start = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1300);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(start + 100);
});

test('a signed-in person can look at the page on purpose', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/?look');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('charlie');
  await expect(page.getByRole('link', { name: /back to the console/i })).toBeVisible();

  // And without asking, `/` still means their own home page.
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspaces$/);
});

test('opens with the command, and clears it', async ({ page }) => {
  await page.goto('/');
  // It is the loading state as well as the opening, so it is on screen before
  // the page behind it exists.
  await expect(page.locator('[data-boot]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('charlie');
  await expect(page.locator('[data-boot]')).toBeHidden({ timeout: 8000 });
});
