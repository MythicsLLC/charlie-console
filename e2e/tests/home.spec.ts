/* The product page at `/`.
 *
 * It is a long page of anchored sections, read downward. What is worth
 * holding on to is not the motion but what it must never cost: the page has
 * to read in full with motion turned off, it has to be navigable from the
 * keyboard, and the things on it you can press have to do what they say.
 *
 * This file used to test a different page - a band of stops dragged sideways
 * by the scroll, with an opening over it. That design is gone, and every
 * test here went on failing against the page that replaced it, which is
 * worse than having no test: a spec that cannot pass stops being read.
 */

import { expect, test, type Page } from '@playwright/test';

import { signIn } from './helpers';

/** The page is behind `/api/me`: until that answers there is nothing on it. */
async function landed(page: Page) {
  await page.goto('/');
  // By the id the hero names itself with, not by its words: the headline is
  // marketing copy and has been rewritten once already, which left every
  // test in this file failing on a page that was working.
  await expect(page.locator('#hm-h1')).toBeVisible();
  await page.waitForTimeout(300);
}

test('reads in full with reduced motion, and never goes sideways', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await landed(page);

  // Nothing left waiting at opacity 0 for a scroll that will never come.
  // Every section of the page is checked, not the ones above the fold.
  const faded = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-reveal], [data-rise]'))
      .filter((el) => Number(getComputedStyle(el).opacity) < 0.99)
      .map((el) => el.className || el.tagName),
  );
  expect(faded).toEqual([]);

  // A page read downward never asks for a sideways scrollbar.
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(1);
});

test('every section of the page is a landmark with a heading', async ({ page }) => {
  await landed(page);
  const sections = await page.locator('main section[id]').all();
  expect(sections.length).toBeGreaterThan(0);
  for (const section of sections) {
    await expect(section.getByRole('heading', { level: 2 })).toBeVisible();
  }

  // The nav across the top is one way in. It is not offered on a phone,
  // where the page is read down and a row of section links would be a
  // second navigation above the first.
  const nav = page.getByRole('navigation', { name: 'Sections of this page' });
  if (!(await nav.count())) return;
  const links = await nav.getByRole('link').all();
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^#/);
    await expect(page.locator(`main section${href}`)).toHaveCount(1);
  }
});

test('the hero sends a visitor to sign in', async ({ page }) => {
  await page.context().clearCookies();
  await landed(page);
  // The hero's own, not the one at the foot: the page says it twice.
  await page.locator('.hm-hero-text .hm-cta').getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('the questions open to their answers', async ({ page }) => {
  await landed(page);
  const faq = page.locator('section#faq details');
  const count = await faq.count();
  expect(count).toBeGreaterThan(1);

  // The first is open, so nobody meets a column of closed triangles and has
  // to guess that there is anything behind them.
  await expect(faq.first()).toHaveAttribute('open', '');
  const shut = faq.nth(1);
  await expect(shut).not.toHaveAttribute('open', '');
  await shut.getByRole('group').or(shut.locator('summary')).first().click();
  await expect(shut).toHaveAttribute('open', '');
});

test('the theme can be turned down before anybody has an account', async ({ page }) => {
  // The one chance to see the product's dark theme without signing in.
  await page.emulateMedia({ colorScheme: 'light' });
  await landed(page);
  const switcher = page.locator('.hm-theme');
  await expect(switcher).toHaveAttribute('aria-pressed', 'false');
  await switcher.click();
  await expect(switcher).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the keyboard reaches the content past the header', async ({ page }) => {
  await landed(page);
  await page.keyboard.press('Tab');
  // First in the tab order, because a header and a hero are a long way to
  // tab through to reach the page itself.
  await expect(page.locator(':focus')).toHaveClass(/hm-skip/);
});

test('a signed-in person can look at the page on purpose', async ({ page }) => {
  await signIn(page, 'analyst');
  await page.goto('/?look');
  await expect(page.locator('#hm-h1')).toBeVisible();
  await expect(page.getByRole('link', { name: /back to the console/i })).toBeVisible();

  // And without asking, `/` still means their own home page.
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspaces$/);
});
