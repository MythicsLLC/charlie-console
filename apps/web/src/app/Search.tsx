/* The console's search: a box in the top bar, and the palette it opens.
 *
 * One box for everything with a name - the pages this account may open, its
 * workspaces, rules, pods, reports and users - because knowing a pod is
 * called ACME-UAT is not the same as knowing pods are under Administration.
 *
 * The box in the bar is a button rather than a field with a second field
 * behind it: one input, one place the caret can be, and nothing to carry
 * from one to the other. It says so by looking like a field and by carrying
 * the key that opens it.
 *
 * Nothing is fetched until it is first opened. The search is a way round the
 * console, not a thing every page should pay for: a page that never gets
 * searched never asks for the lists.
 */

import { Palette } from '@charlie/ui';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate } from 'react-router';

import type { Me } from '../api/auth';
import { usePods, useRules, useUsers, useWorkspaces } from '../api/core';
import { useReports } from '../api/reports';
import { FIND } from '../lib/useFound';
import { allItems, search, sourcesFor, stepped, type Found } from './finder';

/** What the key that opens it is called on this keyboard. */
const APPLE = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const OPEN_KEY = APPLE ? '⌘K' : 'Ctrl K';

export function Search({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  // Once opened, the lists stay fetched: the second search should not wait
  // for the network again, and React Query keeps them fresh.
  const [woken, setWoken] = useState(false);

  // Ctrl/Cmd+K from anywhere, including from inside a text box - it is the
  // way out of the page, so it is not something a field may swallow.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      setWoken(true);
      setOpen((was) => !was);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        className="palette-btn"
        /* Named by what is in it. The icon and the key are decorative and
           hidden, so the name is the word - and on a narrow screen, where
           the word is taken off the screen, it is clipped rather than
           removed so the name survives (`styles/palette.css`).

           It used to carry `aria-label="Search"`, which named it but made
           the name disagree with the words beside it: `⌕ Search Ctrl K` is
           read out by a speech-input user as what they see, and a name of
           just "Search" is not what they said (WCAG 2.5.3, Label in
           Name). A name taken from the contents cannot disagree with them. */
        onClick={() => {
          setWoken(true);
          setOpen(true);
        }}
      >
        <span className="palette-btn-icon" aria-hidden="true">
          ⌕
        </span>
        <span className="palette-btn-text">Search</span>
        <kbd aria-hidden="true">{OPEN_KEY}</kbd>
      </button>
      {/* Mounted only once it has been opened, so an account that never
          searches never fetches a list to search. */}
      {woken && <SearchPalette me={me} open={open} onOpenChange={setOpen} />}
    </>
  );
}

function SearchPalette({ me, open, onOpenChange }: { me: Me; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  // Only the lists whose page this account may open: asking for the rest
  // would be a 403 behind a box that is meant to be the quick way round.
  const want = sourcesFor(me.role);
  const workspaces = useWorkspaces(want.workspaces);
  const rules = useRules(want.rules);
  const pods = usePods(want.pods);
  const reports = useReports(want.reports);
  const users = useUsers(want.users);

  const items = useMemo(
    () =>
      allItems(me.role, {
        workspaces: workspaces.data,
        rules: rules.data,
        pods: pods.data,
        reports: reports.data,
        users: users.data,
      }),
    [me.role, workspaces.data, rules.data, pods.data, reports.data, users.data],
  );
  const { found, more } = useMemo(() => search(items, text), [items, text]);
  // Still arriving: said once, under the box, rather than as a spinner per
  // kind - what is missing is some of the answers, not the search.
  const loading = [workspaces, rules, pods, reports, users].some((q) => q.isLoading);

  // The highlighted row is kept in view when the arrows walk past the bottom
  // of the box. Nothing is set here, so there is nothing to cascade.
  useEffect(() => {
    list.current?.querySelector('[data-at="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at, found]);

  /** Typing is a new search, which starts at the top of its own answers. */
  function type(next: string) {
    setText(next);
    setAt(0);
  }

  /** Closing empties the box: opened again, it is almost never the last
   *  thing somebody looked for that they want next. */
  function setOpen(next: boolean) {
    onOpenChange(next);
    if (!next) type('');
  }

  function go(item: Found) {
    setOpen(false);
    // A record that has no route of its own is looked for on the page that
    // lists it (`useFound`); a page and a workspace are simply opened.
    navigate(item.find ? `${item.to}?${FIND}=${encodeURIComponent(item.find)}` : item.to);
  }

  function keyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (by) {
      event.preventDefault();
      return setAt((now) => stepped(found, now, by));
    }
    if (event.key === 'Enter' && found[at]) {
      event.preventDefault();
      go(found[at]);
    }
  }

  const activeId = found[at] ? `pal-${found[at].id}` : undefined;
  return (
    <Palette open={open} onOpenChange={setOpen} label="Search the console">
      <input
        className="palette-input"
        type="text"
        role="combobox"
        aria-label="Search"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={activeId}
        autoComplete="off"
        autoFocus
        placeholder="Search pages, workspaces, rules, pods, reports and people…"
        value={text}
        onChange={(e) => type(e.target.value)}
        onKeyDown={keyDown}
      />
      <ul className="palette-list" id="palette-list" role="listbox" aria-label="Results" ref={list}>
        {found.map((item, i) => (
          <li
            key={item.id}
            id={`pal-${item.id}`}
            data-at={i === at}
            role="option"
            aria-selected={i === at}
            className={`palette-item${i === at ? ' is-active' : ''}`}
            // Pointer down, not click: the input has the focus and keeps it,
            // and a click that lands after the palette has closed lands on
            // whatever the new page put there.
            onPointerDown={(e) => {
              e.preventDefault();
              go(item);
            }}
            onMouseMove={() => setAt(i)}
          >
            <span className="palette-kind">{item.kind}</span>
            <span className="palette-label">{item.label}</span>
            <span className="palette-hint">{item.hint}</span>
          </li>
        ))}
        {!found.length && (
          <li className="palette-empty">
            {!text.trim()
              ? 'Type to search pages, workspaces, rules, pods, reports and people.'
              : loading
                ? 'Looking…'
                : 'Nothing matches that.'}
          </li>
        )}
      </ul>
      <div className="palette-foot">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Enter</kbd> open
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
        {more > 0 && <span className="palette-more">{more} more — narrow it down</span>}
        {loading && found.length > 0 && <span className="palette-more">still loading…</span>}
      </div>
    </Palette>
  );
}
