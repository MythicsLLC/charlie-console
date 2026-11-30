/* The product page at `/`, which is the only page in the app that animates
 * for its own sake. What is worth holding on to is not the animation but what
 * it must never cost: the page has to read with the motion turned off, and
 * the one thing on it you can touch has to do what it says. */

import { expect, test, type Page } from '@playwright/test';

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
