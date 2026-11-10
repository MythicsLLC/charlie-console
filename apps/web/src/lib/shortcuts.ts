/* A page's own keys.
 *
 * Not navigation: the sidebar is one click and is always on screen, and a
 * console that swallowed single letters to move between pages would be one
 * where typing in the wrong place changed the subject. These are the things
 * a page already has a button for - add one, test this, search the list -
 * under the key somebody would guess for them.
 *
 * A page declares them with `usePageShortcuts` and forgets about them. The
 * shell listens once, because a listener per page is a listener to remove
 * and a key that fires twice where two pages overlap.
 *
 * Nothing fires while somebody is typing, and nothing fires while a dialog,
 * a menu or the search palette is over the page: that is what the keyboard
 * is for then, and `n` in a rule's name is an `n`.
 */

import { createContext, useContext, useEffect, useRef } from 'react';

export interface Shortcut {
  /** The key as the keyboard reports it, lowercase: a single letter or
   *  digit. No modifiers - a page's keys are one press. */
  key: string;
  /** What it does, in the words of the button it stands for. */
  label: string;
  run: () => void;
  /** Offered but not available right now: no rule is selected, this account
   *  may not edit it. Listed on the sheet, greyed, and ignored when
   *  pressed - a key that silently did nothing would read as broken. */
  disabled?: boolean;
}

export interface Registry {
  shortcuts: Shortcut[];
  set: (id: symbol, shortcuts: Shortcut[]) => void;
  clear: (id: symbol) => void;
}

export const Keys = createContext<Registry | null>(null);

/** Whether this key press is somebody typing rather than somebody acting. */
export function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/** Whether a dialog, a menu or the search palette is over the page. */
export const covered = (): boolean => !!document.querySelector('[role="dialog"],[role="menu"],[role="alertdialog"]');

export function usePageShortcuts(shortcuts: Shortcut[]): void {
  const registry = useContext(Keys);
  // One identity per mounted page, so two of the same page side by side
  // would each still own their own keys.
  const id = useRef<symbol | null>(null);
  id.current ??= Symbol('page');

  // What the page offers right now. Kept in a ref and written after the
  // render that produced it, so a key pressed later runs against the page as
  // it stands - `Run test` on the rule selected now, not on the one that was
  // selected when this list last changed shape.
  const latest = useRef(shortcuts);
  useEffect(() => {
    latest.current = shortcuts;
  });

  // Registered by what the list says rather than by its identity: a page
  // rebuilds this array every render, and registering every render is a
  // render loop. The labels and the disabled flags are what the sheet shows,
  // so they are what has to be noticed.
  const signature = shortcuts.map((s) => `${s.key}:${s.label}:${s.disabled ? '0' : '1'}`).join('|');
  useEffect(() => {
    const me = id.current;
    if (!registry || !me) return;
    // The label and the flag come straight from this render - they are what
    // the signature is made of, so they cannot be out of date here. Only
    // `run` goes through the ref, because it is the one that closes over
    // what the page is showing.
    registry.set(
      me,
      shortcuts.map(({ key, label, disabled }) => ({
        key,
        label,
        disabled,
        run: () => latest.current.find((s) => s.key === key)?.run(),
      })),
    );
    return () => registry.clear(me);
    // `registry` is rebuilt whenever anything registers, so depending on it
    // would re-register every page every time any page did.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}

/** Everything the page in front of us offers: the `?` sheet reads it, and so
 *  can a test that wants the keys without pressing them. */
export function useShortcutList(): Shortcut[] {
  return useContext(Keys)?.shortcuts ?? [];
}
