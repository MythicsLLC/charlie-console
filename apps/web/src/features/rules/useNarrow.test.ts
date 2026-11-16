/* Whether the window is too narrow to show a list and a rule side by side.
 *
 * This is asked in JavaScript because the answer decides whether the rule
 * panel is rendered at all, and a panel that is not rendered does not fetch
 * its history and where it is used. So the hook has to follow the window
 * rather than answer once: a browser dragged wider must start showing the
 * panel, and one dragged narrower must stop asking the server for it.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SPLIT_AT, useNarrow } from './useNarrow';

/** A matchMedia whose answer this test controls, with its listeners. */
function media(initial: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: initial,
    media: SPLIT_AT,
    addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
  };
  const asked: string[] = [];
  vi.stubGlobal('matchMedia', (q: string) => {
    asked.push(q);
    return query;
  });
  return {
    asked,
    listeners,
    resize(to: boolean) {
      query.matches = to;
      act(() => listeners.forEach((fn) => fn()));
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the narrow-window question', () => {
  it('asks the one breakpoint the stylesheet splits on', () => {
    const window = media(false);
    renderHook(() => useNarrow());
    expect(new Set(window.asked)).toEqual(new Set([SPLIT_AT]));
    expect(SPLIT_AT).toBe('(max-width: 1000px)');
  });

  it('answers what the window says on the first render', () => {
    media(true);
    expect(renderHook(() => useNarrow()).result.current).toBe(true);
  });

  it('follows the window as it is dragged', () => {
    const window = media(false);
    const { result } = renderHook(() => useNarrow());
    expect(result.current).toBe(false);
    window.resize(true);
    expect(result.current).toBe(true);
    window.resize(false);
    expect(result.current).toBe(false);
  });

  it('stops listening when the page goes', () => {
    // Left behind, the listener holds a setState on an unmounted component,
    // and every resize for the rest of the session calls it.
    const window = media(false);
    const { unmount } = renderHook(() => useNarrow());
    expect(window.listeners.size).toBe(1);
    unmount();
    expect(window.listeners.size).toBe(0);
  });
});
