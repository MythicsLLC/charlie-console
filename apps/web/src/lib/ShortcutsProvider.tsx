/* The shell's half of the page keys: the one listener, and the `?` sheet
 * that says what this page's are. The contract, the context and the hook a
 * page registers with are in `shortcuts.ts` beside this - split so that each
 * file exports one kind of thing and fast refresh keeps working.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { covered, Keys, typing, usePageShortcuts, type Registry, type Shortcut } from './shortcuts';

export function ShortcutsProvider({ children }: { children: ReactNode }) {
  // Keyed by the page that registered them, so a page that unmounts takes
  // its own keys with it and leaves anybody else's alone.
  const [pages, setPages] = useState<Map<symbol, Shortcut[]>>(new Map());
  const [sheet, setSheet] = useState(false);
  const shortcuts = useMemo(() => [...pages.values()].flat(), [pages]);

  const registry = useMemo<Registry>(
    () => ({
      shortcuts,
      set: (id, next) =>
        setPages((was) => {
          const now = new Map(was);
          now.set(id, next);
          return now;
        }),
      clear: (id) =>
        setPages((was) => {
          const now = new Map(was);
          now.delete(id);
          return now;
        }),
    }),
    [shortcuts],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      // A key with a modifier belongs to the browser, or to the search box.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // The sheet is a card explaining the keys, so the next key is what it
      // was explaining them for: it goes, and the key does nothing else.
      if (sheet) {
        event.preventDefault();
        return setSheet(false);
      }
      if (typing(event.target) || covered()) return;
      if (event.key === '?') {
        event.preventDefault();
        return setSheet(true);
      }
      const hit = shortcuts.find((s) => s.key === event.key.toLowerCase());
      if (!hit || hit.disabled) return;
      event.preventDefault();
      hit.run();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [shortcuts, sheet]);

  return (
    <Keys.Provider value={registry}>
      {children}
      {sheet && <ShortcutSheet shortcuts={shortcuts} onClose={() => setSheet(false)} />}
    </Keys.Provider>
  );
}

/** This page's keys, as something to render.
 *
 *  A page that returns early while it loads cannot call the hook - the keys
 *  would be registered on some renders and not others, which is the one
 *  thing hooks may not do. Rendering this instead puts the call inside a
 *  component of its own, where it happens every time or not at all. */
export function PageKeys({ shortcuts }: { shortcuts: Shortcut[] }) {
  usePageShortcuts(shortcuts);
  return null;
}

/** What the key that opens the search is called on this keyboard. */
const APPLE = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

function ShortcutSheet({ shortcuts, onClose }: { shortcuts: Shortcut[]; onClose: () => void }) {
  return (
    // A card, not a dialog: it explains the keys, so it must not take the
    // focus the keys are pressed against, and it goes on the next one.
    <div className="keysheet-backdrop" onClick={onClose}>
      <section className="keysheet" role="note" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        <dl>
          <div className="keysheet-row">
            <dt>
              <kbd>{APPLE ? '⌘' : 'Ctrl'}</kbd>
              <kbd>K</kbd>
            </dt>
            <dd>Search the console</dd>
          </div>
          <div className="keysheet-row">
            <dt>
              <kbd>?</kbd>
            </dt>
            <dd>This list</dd>
          </div>
          <div className="keysheet-sep">{shortcuts.length ? 'On this page' : 'This page has none of its own'}</div>
          {shortcuts.map((s) => (
            <div key={s.key} className={`keysheet-row${s.disabled ? ' is-off' : ''}`}>
              <dt>
                <kbd>{s.key.toUpperCase()}</kbd>
              </dt>
              <dd>{s.label}</dd>
            </div>
          ))}
        </dl>
        <p className="keysheet-foot">Any key closes this. Nothing fires while you are typing.</p>
      </section>
    </div>
  );
}
