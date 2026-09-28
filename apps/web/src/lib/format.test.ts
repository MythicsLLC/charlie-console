import { describe, expect, it } from 'vitest';

import { plural, relTime } from './format';

describe('format', () => {
  it('pluralises', () => {
    expect(plural(1, 'rule')).toBe('1 rule');
    expect(plural(2, 'rule')).toBe('2 rules');
    expect(plural(0, 'business object')).toBe('0 business objects');
  });

  it('describes how long ago', () => {
    const now = Date.parse('2026-09-27T12:00:00Z');
    expect(relTime(null)).toBe('—');
    expect(relTime('2026-09-27T11:59:50Z', now)).toBe('just now');
    expect(relTime('2026-09-27T11:55:00Z', now)).toBe('5 min ago');
    expect(relTime('2026-09-27T10:00:00Z', now)).toBe('2 hrs ago');
    expect(relTime('2026-09-26T12:00:00Z', now)).toBe('1 day ago');
    expect(relTime('2026-06-01T00:00:00Z', now)).toBe('2026-06-01');
  });
});
