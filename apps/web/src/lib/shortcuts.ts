/* The keyboard, in three layers.
 *
 * A page's own keys are lowercase letters, digits and `/`: the things the
 * page already has a button for - add one, test this, filter the list -
 * under the key somebody would guess for them. A page declares them with
 * `usePageShortcuts` and forgets about them. The shell listens once, because
 * a listener per page is a listener to remove and a key that fires twice
 * where two pages overlap.
 *
 * The shell's own keys are capitals: Shift and a letter, so that no page key
 * can ever mean the theme or the sidebar and no sidebar key can ever eat a
 * page's `n`. The case carries the layer.
 *
 * Moving between pages is `g` and then a letter - never a letter on its own.
 * A console where single letters changed the subject would be one where
 * typing in the wrong place navigated away; `g` is a question first, and the
 * card it opens answers it, so the letters are read and not remembered.
 * `g` and `?` are the shell's, and a page may not take them (RESERVED).
 *
 * Nothing fires while somebody is typing, and nothing fires while a dialog,
 * a menu or the search palette is over the page: that is what the keyboard
 * is for then, and `n` in a rule's name is an `n`.
 */

import { createContext, useContext, useEffect, useRef } from 'react';

export interface Shortcut {
  /** The key as the keyboard reports it. A page's are lowercase - a single
   *  letter, a digit or `/` - and the shell's own are capitals, which is to
   *  say Shift and that letter. No other modifiers: one press. */
  key: string;
  /** What it does, in the words of the button it stands for. */
  label: string;
  run: () => void;
  /** Offered but not available right now: no rule is selected, this account
   *  may not edit it. Listed on the sheet, greyed, and ignored when
   *  pressed - a key that silently did nothing would read as broken. */
  disabled?: boolean;
}

/** What the key that opens the search is called on this keyboard - the one
 *  key in the console that is a modifier and a letter, because it is the
 *  browser's shape for a search and not the console's for an action. */
const APPLE = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
export const MOD = APPLE ? '⌘' : 'Ctrl';

/** The two the shell answers for itself, on every page. A page that
 *  registered one of them would be a page where `?` stopped explaining the
 *  keyboard, so the shell reads these first and the page never sees them. */
export const RESERVED: ReadonlySet<string> = new Set(['g', '?']);

/** A page `g` can go to, and the letter it answers to. Worked out from the
 *  sidebar rather than written down twice (`app/pages.ts`). */
export interface Place {
  key: string;
  label: string;
  path: string;
}

/** What the shell hands the provider: where `g` can go, how to go there, and
 *  the shell's own capitals. */
export interface ShellKeys {
  places: readonly Place[];
  go: (path: string) => void;
  actions: readonly Shortcut[];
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
