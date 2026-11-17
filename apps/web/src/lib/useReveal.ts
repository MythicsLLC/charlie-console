/* Text that arrives the way it was written, a few words at a time.
 *
 * For one thing only: a block of text the person did not type, which has
 * replaced a block they did. Format sends a query to the server's parser and
 * gets it back re-indented from end to end, and dropping that in whole is
 * the one moment in the editor where the box changes under somebody without
 * them having touched it. Writing it in says what happened - this is your
 * query, laid out - in the two seconds it takes to read the first line.
 *
 * It is motion, so it is optional: under `prefers-reduced-motion` the text
 * lands in one go. The reading is done at the moment of use rather than held
 * in state, because the setting can be changed while the app is open.
 *
 * The pace is smoui's `PromptEnhancer` - a word every 28ms - with a ceiling
 * on the whole thing, because a prompt is a sentence and a query is forty
 * lines: at one word a tick a long rule would have taken five seconds, which
 * is no longer an effect but a wait. */

import { useCallback, useEffect, useRef } from 'react';

/** How often a few more words go in. */
export const TICK_MS = 28;

/** How long the whole arrival may take, however long the text is. */
export const MOST_MS = 1200;

/** Whether the person has asked for less movement. */
export const stillness = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How many pieces of `split(/(\s+)/)` - words and the gaps between them -
 *  go in per tick for text this long. Two is one word and its space. */
export function pace(parts: number, most = MOST_MS, tick = TICK_MS): number {
  return Math.max(2, Math.ceil(parts / Math.max(1, Math.floor(most / tick))) * 2);
}

export interface Reveal {
  /** Put this text in, a few words at a time. Replaces anything arriving. */
  reveal: (text: string) => void;
  /** Stop, leaving what has arrived. For when the person starts typing. */
  stop: () => void;
}

export function useReveal(show: (text: string) => void): Reveal {
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  // The caller's own `show` as of the last render, so the interval never
  // writes through a closure over a value that has since moved on. Set in an
  // effect rather than in the body: a render may be thrown away, and a ref
  // written during one that was would outlive it.
  const latest = useRef(show);
  useEffect(() => {
    latest.current = show;
  });

  const stop = useCallback(() => {
    clearInterval(timer.current);
    timer.current = undefined;
  }, []);

  useEffect(() => stop, [stop]);

  const reveal = useCallback(
    (text: string) => {
      stop();
      if (stillness()) {
        latest.current(text);
        return;
      }
      const parts = text.split(/(\s+)/);
      const step = pace(parts.length);
      let at = 0;
      timer.current = setInterval(() => {
        at += step;
        latest.current(parts.slice(0, at).join(''));
        if (at >= parts.length) stop();
      }, TICK_MS);
    },
    [stop],
  );

  return { reveal, stop };
}
