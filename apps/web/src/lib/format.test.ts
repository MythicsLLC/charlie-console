import { describe, expect, it } from 'vitest';

import { duration, formatStamp, plural, relTime } from './format';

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

  it('stamps a moment to the second, in the viewer’s own time', () => {
    expect(formatStamp(new Date(2026, 8, 7, 9, 4, 5).toISOString())).toBe('07 Sep 2026, 09:04:05');
  });

  it('reads a long load back as a duration', () => {
    expect(duration(0)).toBe('0s');
    expect(duration(48)).toBe('48s');
    expect(duration(372)).toBe('6m 12s');
    // Zero-padded past a minute, so the readout stops changing width as it ticks.
    expect(duration(305)).toBe('5m 05s');
    // The fifteen minutes a report is allowed, and past the hour.
    expect(duration(900)).toBe('15m 00s');
    expect(duration(3_845)).toBe('1h 04m');
  });
});
