/* How long something has been running, ticking once a second.
 *
 * A BI Publisher report says nothing about its own progress, so elapsed time
 * is the only honest thing a long load can show from one moment to the next.
 * It is a fact rather than an estimate, and it is what tells someone whether
 * to wait or to come back later. */

import { useEffect, useState } from 'react';

/** Seconds since `since`, re-rendering each second while `live` is true. */
export function useElapsed(since: string | null | undefined, live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // Only the interval moves the clock. Setting it as the effect runs would
  // cascade a render, and it buys nothing: `now` is at most a second stale,
  // and a load that has only just started reads 0s either way.
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!since) return 0;
  const started = new Date(since).getTime();
  return Number.isNaN(started) ? 0 : Math.max(0, Math.round((now - started) / 1000));
}

/** The seconds between two stamps, for something already finished. */
export function spanSeconds(from: string, to: string | null): number | null {
  if (!to) return null;
  const started = new Date(from).getTime();
  const ended = new Date(to).getTime();
  if (Number.isNaN(started) || Number.isNaN(ended)) return null;
  return Math.max(0, Math.round((ended - started) / 1000));
}
