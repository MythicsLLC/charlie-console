/* The sentence shown against each flagged record, with the record's own
 * values offered as they are reached for.
 *
 * It is a plain textarea - a reason is prose, and prose is what a textarea
 * is for - with one thing added: typing `{` asks which value goes there, and
 * answers with the columns the query above actually returns. That list is
 * the short one (`reasonText`), and it is the only list that can be right:
 * the run has in hand what the SELECT returned and nothing else, so a name
 * from anywhere else renders as `?` if the library lets it through at all.
 *
 * It behaves as the SQL box does, because the two are read as one editor and
 * a key that works in one must work in the other: the arrows move the
 * highlight, Tab or Enter takes what is highlighted, Escape shuts the list
 * and leaves the brace where it was typed. Ctrl+Space asks without a brace.
 */

import { cx } from '@charlie/ui';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { SchemaColumn } from '../../api/runs';
import { offersFor, typedAt, type ReasonOffer } from './reasonText';

export function ReasonBox({
  id,
  value,
  onChange,
  onCommit,
  returned,
  columns,
  table,
  placeholder,
  rows = 3,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  /** Left for good: what the editor saves on, as every other field does. */
  onCommit: (next: string) => void;
  /** The columns the query returns, as the server read them off it. */
  returned: readonly string[];
  /** The staging table's own columns, for what each one holds. */
  columns: readonly SchemaColumn[];
  /** And the table's name, which is how the token is written. */
  table: string;
  placeholder?: string;
  rows?: number;
}) {
  const box = useRef<HTMLTextAreaElement | null>(null);
  const [open, setOpen] = useState<{ from: number; to: number; offers: ReasonOffer[] } | null>(null);
  const [picked, setPicked] = useState(0);
  // Whether the highlight was moved on purpose. The list opens by itself as
  // a name is typed, so Enter stays the newline it has always been until an
  // arrow or the pointer says a row is being chosen.
  const chose = useRef(false);

  function shut(): void {
    setOpen(null);
    setPicked(0);
    chose.current = false;
  }

  /** What fits where the caret is, if the caret is inside a brace. `asked`
   *  is Ctrl+Space: the list without one, opened on the word being typed. */
  function read(asked = false): void {
    const area = box.current;
    if (!area) return;
    const at = area.selectionStart;
    const typed = typedAt(area.value, at);
    if (!typed && !asked) {
      shut();
      return;
    }
    const where = typed ?? { from: at, to: at, text: '' };
    const offers = offersFor(returned, columns, table, where.text);
    if (!offers.length) {
      shut();
      return;
    }
    setOpen({ from: where.from, to: where.to, offers });
    setPicked(0);
    chose.current = false;
  }

  /** Put a name in over the brace it was found by, so `{Per` becomes
   *  `{PersonName.PersonNumber}` and not `{Per{PersonName.PersonNumber}`. */
  function take(at: number): void {
    const area = box.current;
    const chosen = open?.offers[at];
    if (!area || !open || !chosen) return;
    const next = `${value.slice(0, open.from)}${chosen.token}${value.slice(open.to)}`;
    const caret = open.from + chosen.token.length;
    shut();
    onChange(next);
    // After React has written the value back, or the caret lands in the old
    // text and the browser puts it at the end.
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(caret, caret);
    });
  }

  /* Escape belongs to the list while one is open.
   *
   * The editor is a dialog, and a dialog closes on Escape through a listener
   * on the document - so without this the first Escape throws away the whole
   * rule instead of shutting a list. Caught on the window, which runs first.
   */
  useEffect(() => {
    if (!open) return;
    const mine = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      shut();
    };
    window.addEventListener('keydown', mine, true);
    return () => window.removeEventListener('keydown', mine, true);
  }, [open]);

  function keyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        chose.current = true;
        setPicked((at) => (at + (event.key === 'ArrowDown' ? 1 : open.offers.length - 1)) % open.offers.length);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && chose.current)) {
        event.preventDefault();
        take(picked);
        return;
      }
    }
    if (event.key === ' ' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      read(true);
    }
  }

  return (
    <div className="reason-box">
      <textarea
        id={id}
        ref={box}
        rows={rows}
        value={value}
        placeholder={placeholder}
        aria-autocomplete="list"
        aria-controls={open ? `${id}-names` : undefined}
        aria-expanded={!!open}
        onChange={(event) => {
          onChange(event.target.value);
          // After the value has been written, so the caret is where the
          // character just typed left it.
          requestAnimationFrame(() => read());
        }}
        onKeyDown={keyDown}
        onClick={() => read()}
        onBlur={() => {
          // Not while a row is being clicked: the click lands after the blur.
          requestAnimationFrame(() => shut());
          onCommit(value);
        }}
      />
      {open && (
        <ul className="sql-menu reason-menu" id={`${id}-names`} role="listbox" aria-label="Values this rule can name">
          {open.offers.map((offer, at) => (
            <li key={offer.token}>
              <button
                type="button"
                role="option"
                aria-selected={picked === at}
                className={cx('sql-menu-item', picked === at && 'is-picked')}
                onMouseEnter={() => {
                  chose.current = true;
                  setPicked(at);
                }}
                // Before the blur, or the list is gone by the time it fires.
                onMouseDown={(event) => {
                  event.preventDefault();
                  take(at);
                }}
              >
                <span className="mono">{offer.token}</span>
                <span className="sql-menu-said">{offer.said}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
