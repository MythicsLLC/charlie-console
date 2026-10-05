import { afterEach, describe, expect, it, vi } from 'vitest';

describe('downloadUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('keeps the path the app is served under (e.g. /charlie)', async () => {
    vi.stubEnv('BASE_URL', '/charlie/');
    vi.resetModules();
    const { downloadUrl } = await import('./journey');
    expect(downloadUrl(7, '/business-objects/2/dat/5/download')).toBe(
      '/charlie/api/workspaces/7/business-objects/2/dat/5/download',
    );
  });

  it('is a plain /api path at a domain root', async () => {
    vi.stubEnv('BASE_URL', '/');
    vi.resetModules();
    const { downloadUrl } = await import('./journey');
    expect(downloadUrl(7, '/components/3/transformed')).toBe('/api/workspaces/7/components/3/transformed');
  });
});
