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
  test: { environment: 'jsdom', setupFiles: ['./vitest.setup.ts'] },
});
