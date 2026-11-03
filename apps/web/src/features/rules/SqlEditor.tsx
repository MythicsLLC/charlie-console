/* The SQL box in the rule editor: plain text, except that `{component}` is a
 * chip rather than eleven characters somebody can break in half.
 *
 * The wildcard is the one thing in a rule that is not SQL. Written as text it
 * reads as text, and deleting one brace leaves `{component` - which no longer
 * stands for anything, parses as a syntax error, and says so only when the
 * rule is saved. As a chip it is one object: it goes in whole, comes out
 * whole, and cannot be edited into something that looks almost right.
 *
 * So the box is a contenteditable rather than a textarea - a textarea holds
 * characters and nothing else - and everything else about it stays a plain
 * text box: no rich text, paste arrives as text, and what the server is sent
 * is what `serialize` reads back out, with each chip spelled `{component}`
 * again. Tab is left alone, so the keyboard still leaves the box.
 */

import {
  useEffect,
  useImperativeHandle,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';

import { pieces, serialize, WILDCARD } from './sqlText';

/** Fill the box from the text: text nodes, and a chip per wildcard. */
function render(root: HTMLElement, sql: string): void {
  root.textContent = '';
  for (const piece of pieces(sql)) {
    if (!piece.chip) {
      root.append(document.createTextNode(piece.text));
      continue;
    }
    const chip = document.createElement('span');
    chip.className = 'sql-chip';
    chip.contentEditable = 'false';
    chip.dataset.token = WILDCARD;
    chip.title = 'The table holding the rows being validated. It goes in and comes out whole.';
    chip.textContent = WILDCARD;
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
}: {
  id: string;
  value: string;
  onChange: (sql: string) => void;
  placeholder: string;
  /** Filled in with the one thing the dialog does to the box from outside. */
  handle: RefObject<SqlEditorHandle | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  // What was last read out of the box. The box is uncontrolled - a browser
  // owns the caret while somebody is typing in it - so it is only refilled
  // when the value changed somewhere else: Format, the chip, or Claude.
  const held = useRef(value);

  useEffect(() => {
    const root = box.current;
    // Refilled on the first render, and afterwards only when the value
    // changed somewhere other than in the box itself.
    if (!root || (value === held.current && root.childNodes.length > 0)) return;
    held.current = value;
    render(root, value);
  }, [value]);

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
    render(root, next);
    root.focus();
    setCaret(root, at + text.length);
    onChange(next);
  }

  useImperativeHandle(handle, () => ({
    insertWildcard: () => put(WILDCARD),
    insert: put,
  }));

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
    render(root, next);
    setCaret(root, at + text.length);
    onChange(next);
  }

  /** Enter puts in a newline and nothing else: left to itself a browser
   *  would start a new block, which is a shape this box does not hold. */
  function keyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const root = box.current;
    if (!root) return;
    const at = caretOffset(root);
    const sql = serialize(root);
    const next = `${sql.slice(0, at)}\n${sql.slice(at)}`;
    held.current = next;
    render(root, next);
    setCaret(root, at + 1);
    onChange(next);
  }

  return (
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
      onInput={read}
      onBlur={read}
      onPaste={paste}
      onKeyDown={keyDown}
    />
  );
}
