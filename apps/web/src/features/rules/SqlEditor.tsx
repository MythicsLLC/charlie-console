/* The SQL box in the rule editor: plain text, except that the two things in
 * a rule which are not SQL are chips rather than characters somebody can
 * break in half.
 *
 * Those two are `{component}`, the table holding the rows being validated,
 * and the rule's bind variables - the values it compares against, named
 * instead of written in. Written as text, deleting one brace leaves
 * `{component` or `{HireCodes`: it stands for nothing, parses as a syntax
 * error, and says so only when the rule is saved. As a chip each is one
 * object - it goes in whole, comes out whole, and cannot be edited into
 * something that looks almost right.
 *
 * Typing `{` therefore does not type a brace. It opens the list of what a
 * brace can hold here - the wildcard, this rule's variables, and a way to
 * declare another - because the names are the author's own and nobody should
 * have to remember how they spelt one. Escape closes it and puts the plain
 * brace in, for the rare query that wants a literal one.
 *
 * So the box is a contenteditable rather than a textarea - a textarea holds
 * characters and nothing else - and everything else about it stays a plain
 * text box: no rich text, paste arrives as text, and what the server is sent
 * is what `serialize` reads back out, with each chip spelled `{component}`
 * or `{HireCodes}` again. Tab is left alone, so the keyboard still leaves
 * the box.
 */

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';

import { cx } from '@charlie/ui';

import type { RuleBind } from '../../api/core';
import { pieces, serialize, WILDCARD } from './sqlText';

/** Fill the box from the text: text nodes, and a chip per braced name. */
function render(root: HTMLElement, sql: string, binds: readonly RuleBind[]): void {
  const said = new Map(binds.map((b) => [b.name, b.description]));
  root.textContent = '';
  for (const piece of pieces(
    sql,
    binds.map((b) => b.name),
  )) {
    if (!piece.chip) {
      root.append(document.createTextNode(piece.text));
      continue;
    }
    const token = piece.token ?? WILDCARD;
    const chip = document.createElement('span');
    chip.className = piece.kind === 'bind' ? 'sql-chip is-bind' : 'sql-chip';
    chip.contentEditable = 'false';
    chip.dataset.token = token;
    chip.title =
      piece.kind === 'bind'
        ? said.get(token.slice(1, -1)) || 'A value this rule compares against. It goes in and comes out whole.'
        : 'The table holding the rows being validated. It goes in and comes out whole.';
    chip.textContent = token;
    root.append(chip);
  }
  // A box that ends in a chip has nowhere to put the caret after it.
  root.append(document.createTextNode(''));
  // That trailing node means the box is never `:empty`, so what the
  // placeholder hangs off is said here instead.
  root.dataset.empty = sql ? 'false' : 'true';
}

/** How much text stands before the caret, counting a chip as its wildcard. */
function caretOffset(root: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) {
    return serialize(root).length;
  }
  const upTo = selection.getRangeAt(0).cloneRange();
  upTo.selectNodeContents(root);
  upTo.setEnd(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset);
  const fragment = document.createElement('div');
  fragment.append(upTo.cloneContents());
  return serialize(fragment).length;
}

/** Put the caret where that much text stands before it. */
function setCaret(root: HTMLElement, offset: number): void {
  const selection = window.getSelection();
  if (!selection) return;
  let seen = 0;
  const range = document.createRange();
  const walk = (node: Node): boolean => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const length = child.nodeValue?.length ?? 0;
        if (seen + length >= offset) {
          range.setStart(child, offset - seen);
          return true;
        }
        seen += length;
        continue;
      }
      if (child instanceof HTMLElement && child.dataset.token) {
        seen += child.dataset.token.length;
        if (seen >= offset) {
          range.setStartAfter(child);
          return true;
        }
        continue;
      }
      if (child instanceof HTMLElement && walk(child)) return true;
    }
    return false;
  };
  if (!walk(root)) range.selectNodeContents(root);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export interface SqlEditorHandle {
  /** Put the wildcard in as a chip, where the caret is. */
  insertWildcard: () => void;
  /** Put text in where the caret is: a pod's own code, written as the SQL
   *  would write it. The box owns the caret, so it is the box that puts it
   *  in; the chips beside it are the buttons that ask. */
  insert: (text: string) => void;
}

export function SqlEditor({
  id,
  value,
  onChange,
  placeholder,
  handle,
  binds = [],
  onNewBind,
}: {
  id: string;
  value: string;
  onChange: (sql: string) => void;
  placeholder: string;
  /** Filled in with the one thing the dialog does to the box from outside. */
  handle: RefObject<SqlEditorHandle | null>;
  /** The rule's bind variables: which braced names are chips here, and what
   *  the `{` menu offers. */
  binds?: RuleBind[];
  /** Declare another one. The menu offers it because the name somebody is
   *  reaching for may not exist yet, and leaving the box to go and make it
   *  is how a thought gets lost. */
  onNewBind?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Where the `{` menu is, in the box's own coordinates. Null when shut.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [picked, setPicked] = useState(0);
  // Whether a click in the menu is under way. The box blurs before that
  // click lands, and shutting the menu on the blur would take the offer out
  // from under the pointer.
  const taking = useRef(false);
  // What was last read out of the box. The box is uncontrolled - a browser
  // owns the caret while somebody is typing in it - so it is only refilled
  // when the value changed somewhere else: Format, the chip, or Claude.
  const held = useRef(value);
  // And which names were chips when it was last filled.
  const chipped = useRef('');

  // Which names are chips. Declaring one in the dialog changes nothing about
  // the query's text, so the box has to be told, or `{HireCodes}` would stay
  // the characters it was typed as until something else refilled the box.
  const names = binds.map((b) => b.name).join(',');

  useEffect(() => {
    const root = box.current;
    // Refilled on the first render, when the value changed somewhere other
    // than in the box itself, and when a name became (or stopped being) a
    // chip. The caret is put back where it stood: that last case can happen
    // while somebody is typing here.
    if (!root || (value === held.current && names === chipped.current && root.childNodes.length > 0)) {
      return;
    }
    const here = root.contains(window.getSelection()?.anchorNode ?? null) ? caretOffset(root) : null;
    held.current = value;
    chipped.current = names;
    render(root, value, binds);
    if (here !== null) setCaret(root, here);
    // `binds` is the array behind `names`; re-rendering on its identity would
    // refill the box on every keystroke of the dialog beside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, names]);

  function read(): void {
    const root = box.current;
    if (!root) return;
    const sql = serialize(root);
    held.current = sql;
    root.dataset.empty = sql ? 'false' : 'true';
    onChange(sql);
  }

  function put(text: string): void {
    const root = box.current;
    if (!root) return;
    const at = caretOffset(root);
    const sql = serialize(root);
    const next = sql.slice(0, at) + text + sql.slice(at);
    held.current = next;
    render(root, next, binds);
    root.focus();
    setCaret(root, at + text.length);
    onChange(next);
  }

  useImperativeHandle(handle, () => ({
    insertWildcard: () => put(WILDCARD),
    insert: put,
  }));

  /* ------------------------------------------------------------ the { menu */
  /** What a brace can hold here, in the order somebody reaches for it: the
   *  table first, because every rule has one, then this rule's own values. */
  const offers = [
    { token: WILDCARD, said: 'The table holding the rows being validated' },
    ...binds
      .filter((bind) => bind.name.trim())
      .map((bind) => ({
        token: `{${bind.name}}`,
        said: bind.description || 'A value this rule compares against',
      })),
  ];

  /** Where the caret is, in the box's own coordinates, so the menu opens
   *  under the brace somebody just typed rather than in a corner. */
  function caretAt(root: HTMLElement): { x: number; y: number } {
    const selection = window.getSelection();
    const frame = root.getBoundingClientRect();
    if (!selection || selection.rangeCount === 0) return { x: 8, y: 8 };
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    // A collapsed range in an empty text node has no box of its own, so the
    // element it sits in answers for it. Neither is guaranteed: the top-left
    // of the box is a worse place for the menu than under the caret, and a
    // better one than nowhere, so it never costs the keystroke.
    const rect = range.getClientRects?.()[0] ?? range.startContainer.parentElement?.getBoundingClientRect();
    if (!rect) return { x: 8, y: 8 };
    return { x: rect.left - frame.left, y: rect.bottom - frame.top + 4 };
  }

  function shut(): void {
    setMenu(null);
    setPicked(0);
  }

  /** Take what the menu offered: one of the tokens, or - past the last of
   *  them - a new variable to declare. */
  function take(at: number): void {
    const chosen = offers[at];
    shut();
    if (chosen) {
      put(chosen.token);
      return;
    }
    onNewBind?.();
  }

  /** Paste as text: a query copied out of a mail client brings its fonts. */
  function paste(event: ReactClipboardEvent<HTMLDivElement>): void {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const root = box.current;
    if (!root) return;
    const at = caretOffset(root);
    const sql = serialize(root);
    const next = sql.slice(0, at) + text + sql.slice(at);
    held.current = next;
    render(root, next, binds);
    setCaret(root, at + text.length);
    onChange(next);
  }

  /** The keyboard, in the order the keys matter.
   *
   *  While the menu is open it owns the arrows, Enter and Escape: it is a
   *  list being chosen from, and a newline in the middle of that is not what
   *  the key meant.
   *
   *  `{` opens it rather than typing a brace, because every brace in a rule
   *  stands for something, and the something has a name the author gave it
   *  and should not have to remember. Escape is the way out, and puts the
   *  plain brace in for the rare query that wants a literal one.
   *
   *  Enter puts in a newline and nothing else: left to itself a browser
   *  would start a new block, which is a shape this box does not hold. */
  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const root = box.current;
    if (!root) return;
    const rows = offers.length + 1; // the offers, then "declare another"

    if (menu) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPicked((at) => (at + (event.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        take(picked);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        shut();
        put('{');
        return;
      }
      // Anything else is somebody carrying on typing, so the menu goes.
      if (event.key.length === 1) shut();
    }

    if (event.key === '{') {
      event.preventDefault();
      setPicked(0);
      setMenu(caretAt(root));
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const at = caretOffset(root);
    const sql = serialize(root);
    const next = `${sql.slice(0, at)}\n${sql.slice(at)}`;
    held.current = next;
    render(root, next, binds);
    setCaret(root, at + 1);
    onChange(next);
  }

  return (
    <div className="sql-editor-box">
      <div
        id={id}
        ref={box}
        className="sql-editor-area code-block"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label="SQL"
        aria-multiline="true"
        spellCheck={false}
        data-placeholder={placeholder}
        aria-expanded={menu ? true : undefined}
        aria-haspopup={menu ? 'listbox' : undefined}
        onInput={read}
        onBlur={() => {
          read();
          // Not on a click inside the menu: the mousedown there has already
          // taken the offer, and shutting on the way would undo it.
          if (menu && !taking.current) shut();
        }}
        onPaste={paste}
        onKeyDown={keyDown}
      />
      {menu && (
        <ul
          className="sql-menu"
          role="listbox"
          aria-label="What this brace stands for"
          style={{ left: menu.x, top: menu.y }}
        >
          {offers.map((offer, at) => (
            <li key={offer.token}>
              <button
                type="button"
                role="option"
                aria-selected={picked === at}
                className={cx('sql-menu-item', picked === at && 'is-picked')}
                onMouseEnter={() => setPicked(at)}
                onMouseDown={() => (taking.current = true)}
                onClick={() => {
                  taking.current = false;
                  take(at);
                }}
              >
                <span className="mono">{offer.token}</span>
                <span className="sql-menu-said">{offer.said}</span>
              </button>
            </li>
          ))}
          {/* The name somebody is reaching for may not exist yet, and going
              away to make it is how a thought gets lost. */}
          <li>
            <button
              type="button"
              role="option"
              aria-selected={picked === offers.length}
              className={cx('sql-menu-item', 'is-new', picked === offers.length && 'is-picked')}
              onMouseEnter={() => setPicked(offers.length)}
              onMouseDown={() => (taking.current = true)}
              onClick={() => {
                taking.current = false;
                take(offers.length);
              }}
            >
              <span>+ New bind variable…</span>
              <span className="sql-menu-said">A value this rule compares against</span>
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
