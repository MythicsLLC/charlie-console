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
 * The same list serves the names that are not the author's own either: a
 * column is `"PersonNumber"`, quotes and capitals and all, and typing it
 * from memory is how a rule comes back from the save as `personnumber`. So
 * what fits where the caret is - the columns here, the tables, the words a
 * rule is built out of - is offered as it is typed (`./suggest`), and
 * Ctrl+Space asks for the list without a word to start it.
 *
 * So the box is a contenteditable rather than a textarea - a textarea holds
 * characters and nothing else - and everything else about it stays a plain
 * text box: no rich text, paste arrives as text, and what the server is sent
 * is what `serialize` reads back out, with each chip spelled `{component}`
 * or `{HireCodes}` again. Tab is left alone, so the keyboard still leaves
 * the box.
 *
 * Undo is the box's own (`./editHistory`). A browser keeps an undo list for
 * a contenteditable and drops it the moment script writes into the box, and
 * this box is written into by script on every chip, newline and paste - so
 * Ctrl+Z, Cmd+Z, Ctrl+Y and the Edit menu's Undo and Redo all come here.
 *
 * And a chip put in from outside the box - the wildcard and the variables
 * over it, the dialog's own chips - goes where the caret was, or over what
 * was selected. Clicking a button takes the caret out of the box, so where
 * it stood is remembered as it moves, rather than read at the moment it has
 * already gone.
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
import type { SchemaTable } from '../../api/runs';
import { begin, historyKey, record, redo, undo, type Cause } from './editHistory';
import { pieces, serialize, WILDCARD } from './sqlText';
import { suggest, type Offer } from './suggest';

/** Keys that move the caret out of the word the names list stands over. */
const MOVES = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

/** Which list is open. `brace` is what a `{` may stand for; `word` is what
 *  fits where the caret is, and carries the typed word it replaces. Both
 *  sit at the caret, in the box's own coordinates. */
type Menu =
  | { kind: 'brace'; x: number; y: number }
  | { kind: 'word'; x: number; y: number; from: number; to: number; offers: Offer[] };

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
  // A query that ends in a newline has an empty last line, and a browser
  // draws no line for a newline with nothing after it: the caret sat at the
  // end of the line above, and the first character typed went there too,
  // joining the two lines again. A <br> gives the last line something to be
  // drawn around. It is the box's, not the query's: `serialize` skips it.
  if (sql.endsWith('\n')) {
    const tail = document.createElement('br');
    tail.dataset.tail = 'true';
    root.append(tail);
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

/** How much text stands before a point in the box, chips as their tokens. */
function offsetAt(root: HTMLElement, container: Node, offset: number): number {
  const upTo = document.createRange();
  upTo.selectNodeContents(root);
  upTo.setEnd(container, offset);
  const fragment = document.createElement('div');
  fragment.append(upTo.cloneContents());
  return serialize(fragment).length;
}

/** What is selected in the box, as text offsets, or null when the selection
 *  is somewhere else. A caret is a selection whose ends are the same. */
function selectionIn(root: HTMLElement): { start: number; end: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const start = offsetAt(root, range.startContainer, range.startOffset);
  const end = range.collapsed ? start : offsetAt(root, range.endContainer, range.endOffset);
  return { start: Math.min(start, end), end: Math.max(start, end) };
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
      if (child instanceof HTMLElement && child.tagName === 'BR') {
        if (child.dataset.tail) continue;
        seen += 1;
        if (seen >= offset) {
          range.setStartAfter(child);
          return true;
        }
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
  tables = [],
  onNewBind,
  busy = false,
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
  /** The tables a rule here may read, the rows being validated first: what
   *  the box offers while a name is being typed. Empty until the schema has
   *  loaded, which only means there is nothing to offer yet. */
  tables?: SchemaTable[];
  /** Declare another one. The menu offers it because the name somebody is
   *  reaching for may not exist yet, and leaving the box to go and make it
   *  is how a thought gets lost. */
  onNewBind?: () => void;
  /** The server has the query and is laying it out. The box shows it is
   *  working and refuses the caret meanwhile: a query being re-indented end
   *  to end is not one to be typing into. */
  busy?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Which list is open, and where. Null when shut.
  const [menu, setMenu] = useState<Menu | null>(null);
  const [picked, setPicked] = useState(0);
  // Whether the highlight was moved on purpose. Enter takes an offer only
  // then: the names list opens on its own as somebody types, and a box where
  // Enter sometimes writes a column name instead of a newline is a box that
  // cannot be typed in. Tab takes it either way, which is what Tab is for.
  const chose = useRef(false);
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
  // What Ctrl+Z goes back through (`./editHistory`).
  const history = useRef(begin(value));
  // Where the caret last stood in the box, or what was selected there. A
  // chip button takes the focus when it is clicked, and with it the caret,
  // so this is what says where the chip goes.
  const lastSel = useRef({ start: value.length, end: value.length });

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
    // A value that arrived from outside - Format, Claude, a draft - is a
    // step of its own to undo. Not a name turning into a chip: that changes
    // nothing about the text.
    if (value !== held.current && root.childNodes.length > 0) {
      history.current = record(history.current, { text: value, caret: here ?? value.length }, 'outside', Date.now());
    }
    held.current = value;
    chipped.current = names;
    render(root, value, binds);
    if (here !== null) setCaret(root, here);
    // `binds` is the array behind `names`; re-rendering on its identity would
    // refill the box on every keystroke of the dialog beside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, names]);

  /* Where the caret is, kept as it moves. Read when something is put in
   * from outside the box - by then the click has taken the selection away -
   * and handed to the undo list, so an undo puts the caret back where it
   * stood. Only while what the box shows is what it was last read as: a
   * keystroke moves the caret a moment before it is read, and pairing the
   * new caret with the old text would put an undo's caret one place out. */
  useEffect(() => {
    const seen = (): void => {
      const root = box.current;
      if (!root) return;
      const at = selectionIn(root);
      if (!at) return;
      lastSel.current = at;
      if (serialize(root) === history.current.now.text) {
        history.current = record(history.current, { text: history.current.now.text, caret: at.end }, 'type', 0);
      }
    };
    document.addEventListener('selectionchange', seen);
    return () => document.removeEventListener('selectionchange', seen);
  }, []);

  /* The Edit menu's Undo and Redo, and the box's own right-click menu, ask
   * by `beforeinput` rather than by key. Without this they would reach for
   * the browser's list, which is empty or wrong here. Through a ref, so the
   * listener is added once and always calls this render's `travel`. */
  const steer = useRef<(move: 'undo' | 'redo') => void>(() => {});
  useEffect(() => {
    steer.current = travel;
  });
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const native = (event: InputEvent): void => {
      if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return;
      event.preventDefault();
      steer.current(event.inputType === 'historyUndo' ? 'undo' : 'redo');
    };
    root.addEventListener('beforeinput', native);
    return () => root.removeEventListener('beforeinput', native);
  }, []);

  /* Escape, while a list is open, belongs to the list.
   *
   * The box sits in a dialog, and the dialog closes on Escape - from a
   * listener of its own, on the document, in the capture phase, so an
   * `onKeyDown` here runs far too late to say otherwise. Leaving the list
   * would take the rule being written with it. So the key is caught on the
   * window, which is the one place that runs first, and the list is shut
   * there: the dialog never hears it. The brace list puts the plain brace in
   * on the way out, for the rare query that wants one; the names list stands
   * over what somebody typed, and leaves it alone.
   */
  useEffect(() => {
    if (!menu) return;
    const mine = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      const brace = menu.kind === 'brace';
      shut();
      if (brace) put('{');
    };
    window.addEventListener('keydown', mine, true);
    return () => window.removeEventListener('keydown', mine, true);
    // `put` and `shut` are this render's; the list being open is what this
    // is about, and re-reading them on every keystroke would say nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);

  /** What the box holds now, told to whoever owns it.
   *
   *  Only when it has actually moved: this runs on the way out of the box as
   *  well as on every keystroke, and a blur that reports the same query the
   *  parent already has is an edit that did not happen. The page above reads
   *  it as one - it throws away what it knows about the query, which is what
   *  the reason box below offers its columns from - so leaving the SQL box
   *  to write the sentence emptied the list of names to write it with.
   *
   *  `offering` is false on the way out: a list of what fits where the caret
   *  was is for somebody still typing there. */
  function read(offering = true): void {
    const root = box.current;
    if (!root) return;
    const sql = serialize(root);
    if (sql !== held.current) {
      const caret = caretOffset(root);
      history.current = record(history.current, { text: sql, caret }, 'type', Date.now());
      lastSel.current = { start: caret, end: caret };
    }
    held.current = sql;
    root.dataset.empty = sql ? 'false' : 'true';
    if (sql !== value) onChange(sql);
    // What is being typed may be a name. Not while the brace list is open:
    // that one is about the character, and it closes on the next keystroke.
    if (offering && menu?.kind !== 'brace') offer(root, sql);
  }

  /** Where something put in goes: over what is selected in the box, or at
   *  the caret - and when the box no longer has either, because a button
   *  outside it was clicked, where they last were. */
  function target(root: HTMLElement, length: number): { start: number; end: number } {
    const at = selectionIn(root) ?? lastSel.current;
    return { start: Math.min(at.start, length), end: Math.min(at.end, length) };
  }

  /** The box now holds this, with the caret here: drawn, told to the undo
   *  list, and told to whoever owns the box. Every change the box makes by
   *  script comes through here, so none of them is one Ctrl+Z cannot see. */
  function land(root: HTMLElement, next: string, caret: number, cause: Cause): void {
    held.current = next;
    render(root, next, binds);
    root.focus();
    setCaret(root, caret);
    lastSel.current = { start: caret, end: caret };
    history.current = record(history.current, { text: next, caret }, cause, Date.now());
    onChange(next);
  }

  /** Put text in where the caret is, over what is selected, or over the word
   *  the caret is in (`from` and `to`, from the names list). */
  function put(text: string, from?: number, to?: number): void {
    const root = box.current;
    if (!root) return;
    const sql = serialize(root);
    const at = target(root, sql.length);
    const start = from ?? at.start;
    const next = sql.slice(0, start) + text + sql.slice(to ?? at.end);
    land(root, next, start + text.length, 'act');
  }

  /** One step back or forward through what the box has held. */
  function travel(move: 'undo' | 'redo'): void {
    const root = box.current;
    if (!root || busy) return;
    const moved = (move === 'undo' ? undo : redo)(history.current);
    if (!moved) return;
    history.current = moved;
    shut();
    held.current = moved.now.text;
    render(root, moved.now.text, binds);
    root.focus();
    setCaret(root, moved.now.caret);
    lastSel.current = { start: moved.now.caret, end: moved.now.caret };
    onChange(moved.now.text);
  }

  /** Offer what fits where the caret is.
   *
   *  While a name is being typed, and on Ctrl+Space whether one is or not -
   *  `asked`, which is how the whole list is seen without guessing the first
   *  letter of something. Between words it shuts instead: a list standing
   *  open over a query nobody is naming anything in is in the way. */
  function offer(root: HTMLElement, sql: string, asked = false): void {
    const found = suggest(sql, caretOffset(root), tables, binds);
    if (found.offers.length === 0 || (!asked && !found.text)) {
      shut();
      return;
    }
    chose.current = false;
    setPicked(0);
    setMenu({ kind: 'word', ...caretAt(root), from: found.from, to: found.to, offers: found.offers });
  }

  useImperativeHandle(handle, () => ({
    insertWildcard: () => put(WILDCARD),
    insert: put,
  }));

  /* --------------------------------------------------------------- the list */
  /** What a brace can hold here, in the order somebody reaches for it: the
   *  table first, because every rule has one, then this rule's own values. */
  const braces = [
    { token: WILDCARD, said: 'The table holding the rows being validated' },
    ...binds
      .filter((bind) => bind.name.trim())
      .map((bind) => ({
        token: `{${bind.name}}`,
        said: bind.description || 'A value this rule compares against',
      })),
  ];

  /** And what is on offer now, which is whichever list is open. */
  const offers: { token: string; said: string }[] = menu?.kind === 'word' ? menu.offers : braces;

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
    chose.current = false;
  }

  /** Take what the list offered: one of the tokens, or - past the last of
   *  them, which only the brace list has - a new variable to declare.
   *
   *  A name goes in over the word it was found by, so `"Per` becomes
   *  `"PersonNumber"` rather than `"Per"PersonNumber"`. */
  function take(at: number): void {
    const chosen = offers[at];
    const from = menu?.kind === 'word' ? menu : null;
    shut();
    if (!chosen) {
      onNewBind?.();
      return;
    }
    put(chosen.token, from?.from, from?.to);
  }

  /** Paste as text: a query copied out of a mail client brings its fonts. */
  function paste(event: ReactClipboardEvent<HTMLDivElement>): void {
    event.preventDefault();
    shut();
    const text = event.clipboardData.getData('text/plain');
    const root = box.current;
    if (!root) return;
    const sql = serialize(root);
    // Over what was selected, as a paste anywhere else does.
    const at = target(root, sql.length);
    land(root, sql.slice(0, at.start) + text + sql.slice(at.end), at.start + text.length, 'act');
  }

  /** The keyboard, in the order the keys matter.
   *
   *  While a list is open it owns the arrows, Tab and Escape: it is a list
   *  being chosen from. Enter too, for the brace list - that one was asked
   *  for by typing `{`, and a newline in the middle of it is not what the
   *  key meant. The names list opens on its own, so Enter only takes an
   *  offer there once the arrows have moved the highlight; otherwise it is
   *  the newline it has always been.
   *
   *  Ctrl+Space asks for the names list between words, which is how it is
   *  read down rather than guessed at a letter at a time.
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
    // The offers, and for the brace list "declare another" after them.
    const rows = offers.length + (menu?.kind === 'brace' ? 1 : 0);

    // Undo and redo come first, list open or not: the browser's own would
    // reach for a list this box has no use for.
    const move = historyKey(event);
    if (move) {
      event.preventDefault();
      travel(move);
      return;
    }

    if (menu) {
      // The caret leaving the word takes the list with it: what it offered
      // stood over that word, and putting a name there once the caret has
      // moved writes it somewhere nobody is looking.
      if (menu.kind === 'word' && MOVES.has(event.key)) {
        shut();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        chose.current = true;
        setPicked((at) => (at + (event.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
        return;
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && (menu.kind === 'brace' || chose.current))) {
        event.preventDefault();
        take(picked);
        return;
      }
      // Anything else is somebody carrying on typing. The brace list is
      // about the character just typed and goes; the names list is about the
      // word being typed, and `read` is about to offer it again.
      if (menu.kind === 'brace' && event.key.length === 1) shut();
    }

    if (event.key === ' ' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      offer(root, serialize(root), true);
      return;
    }
    if (event.key === '{') {
      event.preventDefault();
      setPicked(0);
      chose.current = false;
      setMenu({ kind: 'brace', ...caretAt(root) });
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    // Whatever was being typed has been left behind.
    shut();
    const sql = serialize(root);
    const at = target(root, sql.length);
    land(root, `${sql.slice(0, at.start)}\n${sql.slice(at.end)}`, at.start + 1, 'act');
  }

  return (
    <div className={cx('sql-editor-box', busy && 'is-busy')}>
      {/* The sweep across the box while the parser has the query. Hidden
          from screen readers, which have `aria-busy` instead. */}
      {busy && <span className="sql-sweep" aria-hidden="true" />}
      <div
        id={id}
        ref={box}
        className="sql-editor-area code-block"
        aria-busy={busy || undefined}
        contentEditable={!busy}
        suppressContentEditableWarning
        role="textbox"
        aria-label="SQL"
        aria-multiline="true"
        spellCheck={false}
        data-placeholder={placeholder}
        aria-expanded={menu ? true : undefined}
        aria-haspopup={menu ? 'listbox' : undefined}
        onInput={() => read()}
        // A click puts the caret somewhere else, which is the same thing.
        onMouseDown={() => {
          if (menu?.kind === 'word') shut();
        }}
        onBlur={() => {
          read(false);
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
          aria-label={menu.kind === 'brace' ? 'What this brace stands for' : 'What fits here'}
          style={{ left: menu.x, top: menu.y }}
        >
          {offers.map((offer, at) => (
            <li key={`${offer.token}-${at}`}>
              <button
                type="button"
                role="option"
                aria-selected={picked === at}
                className={cx('sql-menu-item', picked === at && 'is-picked')}
                onMouseEnter={() => {
                  chose.current = true;
                  setPicked(at);
                }}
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
              away to make it is how a thought gets lost. Only where a brace
              was typed: the names list offers what there is. */}
          {menu.kind === 'brace' && (
            <li>
              <button
                type="button"
                role="option"
                aria-selected={picked === offers.length}
                className={cx('sql-menu-item', 'is-new', picked === offers.length && 'is-picked')}
                onMouseEnter={() => {
                  chose.current = true;
                  setPicked(offers.length);
                }}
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
          )}
        </ul>
      )}
    </div>
  );
}
