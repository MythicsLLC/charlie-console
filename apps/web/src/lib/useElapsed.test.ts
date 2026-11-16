/* How long something has been running.
 *
 * This is the only honest progress a BI Publisher load can show, so the two
 * things that matter are that it moves while the load is live and stops when
 * it is not - a page left open on a finished load should not be re-rendering
 * once a second forever - and that a stamp the server never wrote reads as
 * nothing rather than as NaN seconds.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spanSeconds, useElapsed } from './useElapsed';

const START = new Date('2026-11-16T10:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

const tick = (seconds: number) =>
  act(() => {
    vi.advanceTimersByTime(seconds * 1000);
  });

describe('seconds since a load started', () => {
  it('reads nothing when nothing has started', () => {
    expect(renderHook(() => useElapsed(null, true)).result.current).toBe(0);
    expect(renderHook(() => useElapsed(undefined, true)).result.current).toBe(0);
  });

  it('counts up once a second while the load is live', () => {
    const { result } = renderHook(() => useElapsed(START.toISOString(), true));
    expect(result.current).toBe(0);
    tick(1);
    expect(result.current).toBe(1);
    tick(29);
    expect(result.current).toBe(30);
  });

  it('stops counting once the load is not live', () => {
    const { result, rerender } = renderHook(({ live }) => useElapsed(START.toISOString(), live), {
      initialProps: { live: true },
    });
    tick(5);
    expect(result.current).toBe(5);
    rerender({ live: false });
    tick(60);
    // The interval is gone, so the clock this reads from stopped where it was.
    expect(result.current).toBe(5);
  });

  it('starts from the stamp, not from when the page was opened', () => {
    // Arriving on a load that has been running for two minutes reads two
    // minutes, not zero.
    const earlier = new Date(START.getTime() - 120_000).toISOString();
    expect(renderHook(() => useElapsed(earlier, true)).result.current).toBe(120);
  });

  it('never reads negative for a stamp in the future', () => {
    const later = new Date(START.getTime() + 5_000).toISOString();
    expect(renderHook(() => useElapsed(later, true)).result.current).toBe(0);
  });

  it('reads nothing for a stamp that is not a date', () => {
    expect(renderHook(() => useElapsed('not a date', true)).result.current).toBe(0);
  });
});

describe('the span of something already finished', () => {
  it('is the seconds between the two stamps, rounded', () => {
    expect(spanSeconds('2026-11-16T10:00:00Z', '2026-11-16T10:00:45Z')).toBe(45);
    expect(spanSeconds('2026-11-16T10:00:00Z', '2026-11-16T10:00:00.400Z')).toBe(0);
    expect(spanSeconds('2026-11-16T10:00:00Z', '2026-11-16T11:30:00Z')).toBe(5400);
  });

  it('is null while it has not finished', () => {
    expect(spanSeconds('2026-11-16T10:00:00Z', null)).toBeNull();
  });

  it('is null rather than NaN when either stamp is not a date', () => {
    expect(spanSeconds('not a date', '2026-11-16T10:00:00Z')).toBeNull();
    expect(spanSeconds('2026-11-16T10:00:00Z', 'not a date')).toBeNull();
  });

  it('never reads negative when the stamps arrive out of order', () => {
    expect(spanSeconds('2026-11-16T10:01:00Z', '2026-11-16T10:00:00Z')).toBe(0);
  });
});
