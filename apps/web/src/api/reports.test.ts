/* Watching a batch of report runs.
 *
 * A BI Publisher report takes ten to fifteen minutes, so the page polls the
 * batch rather than holding a request open. Polling every second for all of
 * it would be hundreds of requests to watch one bar move twice. */

import { describe, expect, it } from 'vitest';

import { pollAfter } from './reports';

describe('how often a running batch is asked about', () => {
  it('is quick at first, where something is about to change', () => {
    expect(pollAfter(0)).toBe(1_000);
    expect(pollAfter(14_999)).toBe(1_000);
  });

  it('settles down once it is clearly a long one', () => {
    expect(pollAfter(15_000)).toBe(3_000);
    expect(pollAfter(59_999)).toBe(3_000);
    expect(pollAfter(60_000)).toBe(5_000);
    expect(pollAfter(14 * 60_000)).toBe(5_000);
  });

  it('costs a couple of hundred requests to watch a full fifteen minutes', () => {
    let elapsed = 0;
    let asks = 0;
    while (elapsed < 15 * 60_000) {
      elapsed += pollAfter(elapsed);
      asks += 1;
    }
    expect(asks).toBeLessThan(250);
    // And not so few that a finished batch sits unnoticed for long.
    expect(asks).toBeGreaterThan(150);
  });
});
