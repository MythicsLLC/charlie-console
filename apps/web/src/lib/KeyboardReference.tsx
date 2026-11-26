/* The whole keyboard, from the sidebar.
 *
 * `?` is the quick card: it goes on the next key, and says what this page's
 * keys would do to what is in front of you. It is no use for learning that
 * the console has a keyboard at all, or for looking up a key for a page you
 * are not on - a card that closes on any key cannot be read and worked
 * against.
 *
 * So the sidebar carries a way in, and it opens a dialog: it stays, it can
 * be scrolled, Escape closes it, and the focus comes back where it was. It
 * puts this page's live keys first - the page's own answer, the same one `?`
 * gives - and then every page's, written down in `lib/keymap`.
 */

import { Modal } from '@charlie/ui';
import { useContext, useState } from 'react';
import { useLocation, useMatches } from 'react-router';

import type { Role } from '../api/auth';
import type { RouteHandle } from '../app/Shell';

import { writtenFor } from './keymap';
import { Keys, MOD, type ShellKeys } from './shortcuts';
import { Press } from './ShortcutsProvider';

function Row({ press, children, off }: { press: React.ReactNode; children: React.ReactNode; off?: boolean }) {
  return (
    <div className={`keymap-row${off ? ' is-off' : ''}`}>
      <dt>{press}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>{children}</dl>
    </section>
  );
}

/** The sidebar's own row, and the dialog behind it. */
export function KeyboardReference({ shell, collapsed, role }: { shell: ShellKeys; collapsed: boolean; role: Role }) {
  const [open, setOpen] = useState(false);
  const registry = useContext(Keys);
  const here = registry?.shortcuts ?? [];

  /* Which page this is, so its live keys can be named and its written ones
     left out - the same page twice over reads as a mistake. Only when this
     is that page itself: inside an opened workspace the live keys are the
     journey's, and the list page's own still belong in the written part. */
  const matches = useMatches();
  const page = [...matches].reverse().find((m) => (m.handle as RouteHandle | undefined)?.page)?.handle as
    RouteHandle | undefined;
  const { pathname } = useLocation();
  const itself = page && pathname === page.page.path ? page.page : null;
  const written = writtenFor(role, itself?.id ?? null);

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-block keyboard-row"
        onClick={() => setOpen(true)}
        tabIndex={collapsed ? -1 : undefined}
      >
        Keyboard shortcuts
        {/* The key that does the same thing, so the dialog teaches its own
            way in rather than being the only one. */}
        <kbd aria-hidden="true">?</kbd>
      </button>

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Keyboard shortcuts"
        size="wide"
        description="Every key the console answers to, here and on every other page."
      >
        <div className="keymap">
          <Section title="Anywhere">
            <Row
              press={
                <>
                  <kbd>{MOD}</kbd>
                  <kbd>K</kbd>
                </>
              }
            >
              Search the console
            </Row>
            <Row press={<kbd>?</kbd>}>This list, for the page you are on</Row>
            {shell.places.length > 0 && (
              <Row
                press={
                  <>
                    <kbd>G</kbd>
                    <kbd>…</kbd>
                  </>
                }
              >
                Go to a page
              </Row>
            )}
            {shell.actions.map((s) => (
              <Row key={s.key} press={<Press shortcut={s} />} off={s.disabled}>
                {s.label}
              </Row>
            ))}
          </Section>

          {shell.places.length > 0 && (
            <Section title="Go to — after G">
              {shell.places.map((place) => (
                <Row key={place.key} press={<kbd>{place.key.toUpperCase()}</kbd>}>
                  {place.label}
                </Row>
              ))}
            </Section>
          )}

          {/* The page itself, not the written list: these say what they
              would act on right now, and a greyed one is a key that is real
              but has nothing to work with yet. */}
          <Section
            title={
              here.length
                ? `On ${itself ? itself.label(role) : 'this page'}, right now`
                : 'This page has no keys of its own'
            }
          >
            {here.map((s) => (
              <Row key={s.key} press={<Press shortcut={s} />} off={s.disabled}>
                {s.label}
              </Row>
            ))}
          </Section>

          {written.map((page) => (
            <Section key={page.where} title={page.where}>
              {page.notes.map((note) => (
                <Row key={note.press} press={<kbd>{note.press}</kbd>}>
                  {note.does}
                </Row>
              ))}
            </Section>
          ))}
        </div>
        <p className="keymap-foot">
          A page&apos;s keys are lowercase, and nothing fires while you are typing or while a dialog is open. The
          console&apos;s own are capitals — Shift and the letter — so neither can ever be mistaken for the other.
        </p>
      </Modal>
    </>
  );
}
