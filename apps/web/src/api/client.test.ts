import { afterEach, describe, expect, it, vi } from 'vitest';

import { api, ApiError } from './client';

function answers(status: number, body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, statusText: 'Unprocessable Content' })),
  );
}

describe('api errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says which field was rejected and why', async () => {
    answers(422, {
      detail: [
        { type: 'string_pattern_mismatch', loc: ['body', 'catalogPath'], msg: "String should match pattern '^/'" },
      ],
    });
    await expect(api('/api/reports', { method: 'POST', body: {} })).rejects.toThrow(
      "catalogPath: String should match pattern '^/'",
    );
  });

  it('joins several rejected fields', async () => {
    answers(422, {
      detail: [
        { loc: ['body', 'name'], msg: 'Field required' },
        { loc: ['body', 'tableName'], msg: 'String should have at least 2 characters' },
      ],
    });
    await expect(api('/api/reports', { method: 'POST', body: {} })).rejects.toThrow(
      'name: Field required; tableName: String should have at least 2 characters',
    );
  });

  it('passes a plain detail through as it is', async () => {
    answers(409, { detail: 'Legislations is already in the library' });
    await expect(api('/api/reports', { method: 'POST', body: {} })).rejects.toThrow(
      'Legislations is already in the library',
    );
  });

  it('falls back to the status text when the body says nothing useful', async () => {
    answers(422, { detail: [{ loc: ['body'], msg: 42 }] });
    await expect(api('/api/reports', { method: 'POST', body: {} })).rejects.toThrow(ApiError);
    await expect(api('/api/reports', { method: 'POST', body: {} })).rejects.toThrow('Unprocessable Content');
  });

  it('puts every failed call in the console, with the path, status and reason', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers(502, { detail: "Gemini couldn't answer that request.", ok: false });
    const failed = await api('/api/ai/models/5/try', { method: 'POST' }).catch((err: unknown) => err);
    expect(logged).toHaveBeenCalledWith(
      "[Charlie] POST /api/ai/models/5/try failed (502): Gemini couldn't answer that request.",
      { detail: "Gemini couldn't answer that request.", ok: false },
    );
    // And the body rides on the error, for a caller that draws more than the reason.
    expect((failed as ApiError).body).toEqual({ detail: "Gemini couldn't answer that request.", ok: false });
  });

  it('says so in the console when the server never answered', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(api('/api/me')).rejects.toThrow('Failed to fetch');
    expect(logged).toHaveBeenCalledWith('[Charlie] GET /api/me failed (no response): Failed to fetch');
  });
});
