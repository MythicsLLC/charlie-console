/* The shell's half of the keyboard: the one listener, the `g` card that says
 * where it can go, and the `?` sheet that says what everything is. The
 * contract, the context and the hook a page registers with are in
 * `shortcuts.ts` beside this - split so that each file exports one kind of
 * thing and fast refresh keeps working.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  covered,
  Keys,
  RESERVED,
  typing,
  usePageShortcuts,
  type Registry,
  type ShellKeys,
  type Shortcut,
} from './shortcuts';

/** Which card is over the page, if either. Both are read-only cards that go
 *  on the next key, so only one can be up at a time. */
type Card = 'sheet' | 'go' | null;

export function ShortcutsProvider({ shell, children }: { shell?: ShellKeys; children: ReactNode }) {
  // Keyed by the page that registered them, so a page that unmounts takes
  // its own keys with it and leaves anybody else's alone.
  const [pages, setPages] = useState<Map<symbol, Shortcut[]>>(new Map());
  const [card, setCard] = useState<Card>(null);
  const shortcuts = useMemo(() => [...pages.values()].flat(), [pages]);

  // The shell rebuilds this every render - its labels say whether the
  // sidebar is open and which theme is next - so it is read through a ref.
  // Depending on it would re-subscribe the listener on every render of the
  // whole console.
  const latest = useRef(shell);
  useEffect(() => {
    latest.current = shell;
  });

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
      // Shift is not one of those: the shell's own keys are capitals.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const here = latest.current;
      // A card is a card explaining something, so the next key is what it
      // was explaining it for: it goes, and the key does nothing else -
      // except on the `g` card, where the next key is the answer to it.
      if (card) {
        event.preventDefault();
        if (card === 'go' && event.key !== 'Escape') {
          const place = here?.places.find((p) => p.key === event.key.toLowerCase());
          if (place) here?.go(place.path);
        }
        return setCard(null);
      }
      if (typing(event.target) || covered()) return;
      if (event.key === '?') {
        event.preventDefault();
        return setCard('sheet');
      }
      // Asked, not assumed: `g` opens the list of destinations and the letter
      // after it is read off that list.
      if (event.key === 'g' && here?.places.length) {
        event.preventDefault();
        return setCard('go');
      }
      // The shell's own, by exact key: `T` is Shift and t, and `t` is the
      // page's. Read before the page's so the case cannot be argued over.
      const mine = here?.actions.find((s) => s.key === event.key);
      if (mine) {
        if (mine.disabled) return;
        event.preventDefault();
        return mine.run();
      }
      if (RESERVED.has(event.key.toLowerCase())) return;
      const hit = shortcuts.find((s) => s.key === event.key.toLowerCase());
      if (!hit || hit.disabled) return;
      event.preventDefault();
      hit.run();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [shortcuts, card]);

  return (
    <Keys.Provider value={registry}>
      {children}
      {card === 'sheet' && <ShortcutSheet shortcuts={shortcuts} shell={shell} onClose={() => setCard(null)} />}
      {card === 'go' && <GoCard places={shell?.places ?? []} onClose={() => setCard(null)} />}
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

/** A capital is Shift and that letter, and is shown as such: `T` on its own
 *  would read as a key somebody could press. */
function Press({ shortcut }: { shortcut: Shortcut }) {
  const shifted = shortcut.key.length === 1 && shortcut.key !== shortcut.key.toLowerCase();
  return (
    <>
      {shifted && <kbd>⇧</kbd>}
      <kbd>{shortcut.key.toUpperCase()}</kbd>
    </>
  );
}

function Row({ children, keys, off }: { children: ReactNode; keys: ReactNode; off?: boolean }) {
  return (
    <div className={`keysheet-row${off ? ' is-off' : ''}`}>
      <dt>{keys}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/* A card, not a dialog: it explains the keys, so it must not take the focus
   the keys are pressed against, and it goes on the next one. */
function Backdrop({
  label,
  narrow,
  children,
  onClose,
}: {
  label: string;
  /** One list, so it is the width of one list rather than of the sheet. */
  narrow?: boolean;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="keysheet-backdrop" onClick={onClose}>
      <section
        className={`keysheet${narrow ? ' is-narrow' : ''}`}
        role="note"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </section>
    </div>
  );
}

function ShortcutSheet({
  shortcuts,
  shell,
  onClose,
}: {
  shortcuts: Shortcut[];
  shell?: ShellKeys;
  onClose: () => void;
}) {
  const places = shell?.places ?? [];
  return (
    <Backdrop label="Keyboard shortcuts" onClose={onClose}>
      <h2>Keyboard shortcuts</h2>
      {/* Two columns, and the division is what it says it is: everything the
          console answers to wherever you are, then what this page adds. A
          section is never split down the middle of itself. */}
      <div className="keysheet-cols">
        <dl>
          <Row
            keys={
              <>
                <kbd>{APPLE ? '⌘' : 'Ctrl'}</kbd>
                <kbd>K</kbd>
              </>
            }
          >
            Search the console
          </Row>
          <Row keys={<kbd>?</kbd>}>This list</Row>
          {places.length > 0 && (
            <Row
              keys={
                <>
                  <kbd>G</kbd>
                  <kbd>…</kbd>
                </>
              }
            >
              Go to a page
            </Row>
          )}
          {(shell?.actions ?? []).map((s) => (
            <Row key={s.key} keys={<Press shortcut={s} />} off={s.disabled}>
              {s.label}
            </Row>
          ))}

          {places.length > 0 && (
            <>
              <div className="keysheet-sep">
                After <kbd>G</kbd>
              </div>
              {places.map((place) => (
                <Row key={place.key} keys={<kbd>{place.key.toUpperCase()}</kbd>}>
                  {place.label}
                </Row>
              ))}
            </>
          )}
        </dl>

        <dl>
          <div className="keysheet-sep">{shortcuts.length ? 'On this page' : 'This page has none of its own'}</div>
          {shortcuts.map((s) => (
            <Row key={s.key} keys={<Press shortcut={s} />} off={s.disabled}>
              {s.label}
            </Row>
          ))}
        </dl>
      </div>
      <p className="keysheet-foot">Any key closes this. Nothing fires while you are typing.</p>
    </Backdrop>
  );
}

/** Where `g` can go. Up while the letter after it is being decided, which is
 *  why it lists them rather than expecting them to be known. */
function GoCard({ places, onClose }: { places: readonly { key: string; label: string }[]; onClose: () => void }) {
  return (
    <Backdrop label="Go to a page" narrow onClose={onClose}>
      <h2>Go to…</h2>
      <dl>
        {places.map((place) => (
          <Row key={place.key} keys={<kbd>{place.key.toUpperCase()}</kbd>}>
            {place.label}
          </Row>
        ))}
      </dl>
      <p className="keysheet-foot">Any other key stays here.</p>
    </Backdrop>
  );
}
