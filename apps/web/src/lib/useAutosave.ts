/* Saving without a Save button, for the forms where saving is reversible.
 *
 * A dialog that asks for a decision keeps its button: creating a thing,
 * changing a rule's SQL (which sends it back to draft), restructuring a
 * workspace (which drops a removed component's rows), granting access,
 * storing a secret. Everything else here is an edit to something that
 * already exists, where saving is the obvious thing to do and a button in
 * the way of it is the only reason an edit is ever lost.
 *
 * When: a field saves as it is left, and the whole form saves as the dialog
 * closes. Not on every keystroke - a request per character is a row per
 * character in the audit trail - and not on a timer, because "it saved
 * somewhere in the last second" is not something a person can see happening.
 *
 * What it will not do:
 *
 *   - send what has not changed. Values are compared with what was last
 *     saved, so leaving a field you did not touch is free.
 *   - send what the server is sure to refuse. A form says what makes its
 *     values savable (`can`), and until they are the state reads "not
 *     saved" with the reason, rather than a toast per blur.
 *   - overtake itself. A save started while one is in flight waits for it
 *     and then sends the latest values, once.
 */

import { useRef, useState } from 'react';

import { errorText } from './format';

export interface SaveState {
  kind: 'clean' | 'saving' | 'saved' | 'blocked' | 'failed';
  /** When the last save landed, for the "Saved 14:32" line. */
  at?: Date;
  /** Why it is not saved: the form's own reason, or the server's. */
  message?: string;
}

export interface Autosave<T> {
  state: SaveState;
  /** Save these values if they differ from the last saved ones. */
  flush: (values: T) => void;
  /** Take these as already saved: after an explicit save, or a reopen. */
  seed: (values: T) => void;
  /** Whether anything is waiting to be written. */
  dirty: (values: T) => boolean;
}

export interface AutosaveOptions<T> {
  /** What is in the record now, so an untouched form sends nothing. */
  initial: T;
  save: (values: T) => Promise<unknown>;
  /** "" when these values can be sent, else why they cannot. */
  can?: (values: T) => string;
  /** Called after a save lands, e.g. to fold the server's answer back in. */
  onSaved?: (values: T) => void;
}

/** One spelling per value, so "has this changed?" is one comparison. */
const key = (values: unknown): string => JSON.stringify(values);

export function useAutosave<T>({ initial, save, can, onSaved }: AutosaveOptions<T>): Autosave<T> {
  const saved = useRef(key(initial));
  const busy = useRef(false);
  const queued = useRef<T | null>(null);
  const [state, setState] = useState<SaveState>({ kind: 'clean' });

  // Plain functions, not useCallback: `write` calls itself for whatever
  // queued up while it was away, which is a shape manual memoization cannot
  // keep hold of - and the compiler memoizes what is worth memoizing.
  async function write(values: T): Promise<void> {
    busy.current = true;
    setState({ kind: 'saving' });
    try {
      await save(values);
      saved.current = key(values);
      setState({ kind: 'saved', at: new Date() });
      onSaved?.(values);
    } catch (err) {
      // The values stay unsaved, so the next blur tries them again - and
      // the line in the footer says what the server said meanwhile.
      setState({ kind: 'failed', message: errorText(err) });
    } finally {
      busy.current = false;
      const next = queued.current;
      queued.current = null;
      if (next !== null && key(next) !== saved.current) void write(next);
    }
  }

  function flush(values: T): void {
    if (key(values) === saved.current) return;
    const why = can?.(values) ?? '';
    if (why) {
      setState({ kind: 'blocked', message: why });
      return;
    }
    if (busy.current) {
      queued.current = values;
      return;
    }
    void write(values);
  }

  function seed(values: T): void {
    saved.current = key(values);
  }

  function dirty(values: T): boolean {
    return key(values) !== saved.current;
  }

  return { state, flush, seed, dirty };
}
