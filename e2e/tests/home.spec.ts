/* The product page at `/`, which is the only page in the app that animates
 * for its own sake. What is worth holding on to is not the animation but what
 * it must never cost: the page has to read with the motion turned off, and
 * the one thing on it you can touch has to do what it says. */

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './helpers';

/** The page is behind `/api/me`: until that answers, `/` is a spinner, and a
 *  test that goes looking for a scene before then finds nothing. */
async function landed(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Charlie');
}

test('reads in full with reduced motion, and never pins', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await landed(page);

  // Nothing waiting at opacity 0 for a scroll that will never come.
  const faded = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll('.scene-h, .scene-body, .held, .kept-grid li')).filter(
        (el) => Number(getComputedStyle(el).opacity) < 0.99,
      ).length,
  );
  expect(faded).toBe(0);

  // The curtain is an opening, not a gate: with no opening to play it is
  // never in the document at all.
  await expect(page.locator('[data-curtain]')).toHaveCount(0);

  // And no smoother, so the page is as long as its content and no longer.
  await expect(page.locator('#smooth-wrapper')).not.toHaveAttribute('style', /position: fixed/);
});

test('the key the page builds is the key the transform would build', async ({ page }) => {
  await landed(page);
  // By the scene's own place in the flow, not by a number: the suite runs at
  // three viewports and a pinned scene is as long as the pin.
  await page.evaluate(() => {
    const keys = document.querySelector('#keys') as HTMLElement;
    const middle = keys.offsetTop + keys.offsetHeight / 2 - window.innerHeight / 2;
    window.scrollTo({ top: middle, behavior: 'instant' as ScrollBehavior });
  });
  await page.waitForTimeout(1600);

  // A person number on its own gives one worker's two work relationships the
  // same key twice, which is the whole reason a component counts anything.
  const keys = page.locator('[data-keys-out] span');
  await expect(keys.nth(0)).toHaveText('P100294');
  await expect(keys.nth(1)).toHaveText('P100294');

  // `force`, because the smoother is still easing the page under the chip and
  // Playwright will not click a target it considers to be moving.
  await page.locator('[data-chip="iter"]').click({ force: true });
  await expect(keys.nth(0)).toHaveText('P100294_1');
  await expect(keys.nth(1)).toHaveText('P100294_2');
  await expect(page.locator('[data-slot] .key-chip')).toHaveCount(2);
});

test('the journey pins, and the row arrives at the pod', async ({ page }) => {
  await landed(page);
  const stations = page.locator('[data-station]');
  await page.evaluate(() => window.scrollTo({ top: 1200, behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(700);
  await expect(stations.first()).toHaveClass(/is-on/);

  await page.evaluate(() => window.scrollTo({ top: 3600, behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(1200);
  await expect(stations.last()).toHaveClass(/is-on/);
});

test('the wall of sheets is walked along sideways', async ({ page }) => {
  await landed(page);
  const rail = page.locator('[data-wall]');
  const where = () => rail.evaluate((el) => el.getBoundingClientRect().left);

  await page.evaluate(() => {
    const spacer = (document.querySelector('#sheets')!.closest('.pin-spacer') ??
      document.querySelector('#sheets')) as HTMLElement;
    window.scrollTo({ top: spacer.offsetTop + 40, behavior: 'instant' as ScrollBehavior });
  });
  await page.waitForTimeout(900);
  const start = await where();

  await page.evaluate(() => {
    const spacer = (document.querySelector('#sheets')!.closest('.pin-spacer') ??
      document.querySelector('#sheets')) as HTMLElement;
    window.scrollTo({
      top: spacer.offsetTop + spacer.offsetHeight * 0.8,
      behavior: 'instant' as ScrollBehavior,
    });
  });
  await page.waitForTimeout(1400);
  expect(await where()).toBeLessThan(start - 200);
});

test('a signed-in person can look at the page on purpose', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/?look');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Charlie');
  await expect(page.getByRole('link', { name: /back to the console/i })).toBeVisible();

  // And without asking, `/` still means their own home page.
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspaces$/);
});

test('opens with the curtain, and lifts it', async ({ page }) => {
  await page.goto('/');
  // It is the loading state as well as the opening, so it is on screen
  // before the page behind it exists.
  await expect(page.locator('[data-curtain]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Charlie');
  await expect(page.locator('[data-curtain]')).toBeHidden({ timeout: 8000 });
});

test('everything on the page starts on the same column line', async ({ page }) => {
  await landed(page);
  await page.waitForTimeout(600);
  const lefts = await page.evaluate(() =>
    [
      '.ap-bar-brand',
      '.hero-name',
      '.hero-tagline',
      '#journey .scene-h',
      '#sheets .scene-h',
      '#workbook .scene-h',
      '#keys .scene-h',
      '#rules .scene-h',
      '#load .scene-h',
      '#kept .scene-h',
      '.end-h',
      '.kept-grid',
    ]
      .map((sel) => document.querySelector(sel))
      .filter((el): el is HTMLElement => !!el)
      .map((el) => Math.round(el.getBoundingClientRect().left)),
  );
  // One margin, one grid: the page this replaced had nine different left
  // edges on one screen, which is what "alignment" meant.
  expect(new Set(lefts).size).toBe(1);
});
