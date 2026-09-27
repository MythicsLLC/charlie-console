/* End-to-end tests against a running stack.
 *
 *   CI (promote workflow): the Compose stack on http://localhost:8080
 *   Locally:               E2E_BASE_URL=http://localhost:5173 pnpm e2e
 *
 * The stack must be in dev-login mode with the mockup's seeded accounts. */

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8080',
    // The CI production stack serves localhost with Caddy's local CA.
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === '1',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // The two viewports Part B §B6 checks against the mockup, plus a phone.
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1536, height: 674 } } },
    { name: 'laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
