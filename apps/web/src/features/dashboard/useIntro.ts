import { useEffect, useState } from 'react';

const INTRO_MS = 700;

/** True when nothing should animate: the viewer asked for less motion, or
 *  there is no way to ask (tests). */
const still = (): boolean =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 0 → 1, eased, each time `key` changes: the headline numbers count up and
 *  the ring fills on arrival and when the pod or range changes, not on every
 *  live refresh. */
export function useIntro(key: string): number {
  const [state, setState] = useState({ key, t: 0 });
  useEffect(() => {
    if (still()) return;
    let frame = 0;
    // Timed from the first frame's own clock, so it never starts behind zero.
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / INTRO_MS);
      setState({ key, t });
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [key]);
  if (still()) return 1;
  return state.key === key ? 1 - Math.pow(1 - state.t, 3) : 0;
}
