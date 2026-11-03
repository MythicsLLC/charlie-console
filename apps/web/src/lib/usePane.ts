/* A pane that folds to a rail and is dragged wider by the edge it shares
 * with what sits beside it.
 *
 * The workspace's HDL structure pane has worked this way since it was built:
 * a grip on the shared edge, a drag that is followed on the window rather
 * than on the handle, a double-click back to the width it started at, the
 * arrows for a keyboard, and both the width and the fold remembered in this
 * browser. The Rule Library's list needed the same thing, so rather than a
 * second implementation that would drift from the first, the behaviour is
 * here and both panes are it.
 *
 * Only the behaviour: what the rail looks like folded, and where the handle
 * sits, belong to each pane's own markup and stylesheet.
 */

import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react';

export interface PaneBounds {
  /** The floor, the ceiling, and where a double-click puts it back. */
  min: number;
  max: number;
  start: number;
}

export interface PaneKeys {
  /** Where the width and the fold are remembered, per pane. */
  width: string;
  collapsed: string;
}

export interface Pane {
  width: number;
  collapsed: boolean;
  toggle: () => void;
  /** Unfold it, wherever it stands. For the page around the pane: something
   *  outside has just changed what is in it, and a pane that stayed folded
   *  would have swallowed the change. */
  open: () => void;
  /** Whether a drag is in progress, for the handle's own styling. */
  dragging: boolean;
  /** Everything the separator needs: spread onto the handle element. */
  handle: {
    role: 'separator';
    'aria-orientation': 'vertical';
    'aria-valuenow': number;
    'aria-valuemin': number;
    'aria-valuemax': number;
    tabIndex: number;
    onPointerDown: (event: PointerEvent) => void;
    onDoubleClick: () => void;
    onKeyDown: (event: ReactKeyboardEvent) => void;
  };
}

const read = (key: string, fallback: number, clamp: (px: number) => number): number => {
  try {
    const kept = Number(localStorage.getItem(key));
    // Clamped on the way in too: a width kept before these bounds changed, or
    // edited by hand, must not leave the pane unusable.
    return kept ? clamp(kept) : fallback;
  } catch {
    return fallback;
  }
};

const readFold = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

const keep = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* this browser only, and a pane that forgets its width still works */
  }
};

export function usePane(keys: PaneKeys, bounds: PaneBounds): Pane {
  const clamp = (px: number) => Math.min(bounds.max, Math.max(bounds.min, Math.round(px)));
  const [width, setWidth] = useState(() => read(keys.width, bounds.start, clamp));
  const [collapsed, setCollapsed] = useState(() => readFold(keys.collapsed));
  // Where a drag began: the pointer's x, and the width it started from. Null
  // whenever nothing is being dragged.
  const [from, setFrom] = useState<{ x: number; width: number } | null>(null);

  // The drag is followed on the window, not on the handle: the pointer leaves
  // a 12px strip at the first quick movement, and a capture the handle owns
  // would be lost with it.
  useEffect(() => {
    if (!from) return;
    const move = (e: globalThis.PointerEvent) => setWidth(clamp(from.width + e.clientX - from.x));
    const stop = () => setFrom(null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    // Mid-drag the pointer is over what sits beside the pane, which would
    // otherwise select the text under it.
    document.body.classList.add('is-col-resizing');
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      document.body.classList.remove('is-col-resizing');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from]);

  // Kept once the drag is over rather than on every pixel of it.
  useEffect(() => {
    if (from) return;
    keep(keys.width, String(width));
  }, [from, width, keys.width]);

  function fold(next: boolean) {
    setCollapsed(next);
    keep(keys.collapsed, next ? '1' : '0');
  }

  return {
    width,
    collapsed,
    toggle: () => fold(!collapsed),
    open: () => {
      if (collapsed) fold(false);
    },
    dragging: !!from,
    handle: {
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-valuenow': width,
      'aria-valuemin': bounds.min,
      'aria-valuemax': bounds.max,
      tabIndex: 0,
      onPointerDown: (event: PointerEvent) => {
        event.preventDefault(); // nothing is selected by a drag
        setFrom({ x: event.clientX, width });
      },
      onDoubleClick: () => setWidth(bounds.start),
      onKeyDown: (event: ReactKeyboardEvent) => {
        const step = event.shiftKey ? 48 : 16;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          setWidth((w) => clamp(w + (event.key === 'ArrowLeft' ? -step : step)));
        }
        if (event.key === 'Home') {
          event.preventDefault();
          setWidth(bounds.start);
        }
      },
    },
  };
}
