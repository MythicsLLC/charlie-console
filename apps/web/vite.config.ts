import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In development the API runs on :8000 and Vite proxies /api to it, so the
// browser sees one origin and the session cookie needs no CORS.
const API = process.env.CHARLIE_API_URL ?? 'http://localhost:8000';

export default defineConfig({
  plugins: [react()],
  // "/" by default; "/charlie/" when served under a path (e.g. ai.smarterp.com/charlie/).
  base: process.env.CHARLIE_BASE_PATH ?? '/',
  // strictPort: the OIDC redirect URL names this port, so never drift.
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: API, changeOrigin: false } } },
  preview: { port: 4173, proxy: { '/api': { target: API, changeOrigin: false } } },
  build: { sourcemap: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    /* `pnpm --filter @charlie/web test:coverage`. The thresholds are set just
     * under what the suite covers today, so the number can go up and cannot
     * quietly come back down. They are not a target: the page components the
     * uncovered half is made of are walked by the Playwright suite in `e2e/`,
     * which this cannot see, and chasing the percentage with shallow renders
     * would buy a bigger number and no more certainty. */
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      // The entry point mounts React and nothing else; a test of it tests React.
      exclude: ['src/main.tsx', 'src/**/*.test.{ts,tsx}'],
      reporter: ['text-summary'],
      thresholds: { statements: 56, branches: 45, functions: 45, lines: 56 },
    },
  },
});
