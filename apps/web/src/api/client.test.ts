import { afterEach, describe, expect, it, vi } from 'vitest';

import { api, ApiError } from './client';

function answers(status: number, body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, statusText: 'Unprocessable Content' })),
  );
}

describe('api errors', () => {
  afterEach(() => vi.unstubAllGlobals());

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
});
