/* The reason box's chips, and what Ctrl+Z makes of them.
 *
 * A textarea keeps its own undo list until script sets its value, so a token
 * put in by a chip or by the list goes in the way a keystroke does - through
 * the browser's `insertText` - and lands where the caret is rather than on
 * the end of the sentence. jsdom has no `insertText`, so here the fallback
 * path is what runs, and what is checked is where the token lands; that the
 * browser's path is asked for first is checked on its own. */

import { fireEvent, render, screen } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReasonBox, type ReasonBoxHandle } from './ReasonBox';
import { typeInto } from './typeInto';

function Holder({
  start,
  handle,
  onChange,
}: {
  start: string;
  handle: React.RefObject<ReasonBoxHandle | null>;
  onChange: (next: string) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <>
      <ReasonBox
        id="reason"
        handle={handle}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
        onCommit={() => {}}
        returned={['PersonNumber']}
        columns={[]}
        table="PersonName"
      />
      <button type="button">elsewhere</button>
    </>
  );
}

function show(start: string) {
  const handle = createRef<ReasonBoxHandle>();
  const onChange = vi.fn();
  render(<Holder start={start} handle={handle} onChange={onChange} />);
  const area = document.getElementById('reason') as HTMLTextAreaElement;
  return { area, handle, onChange };
}

/** The caret, or a selection, as a click or a drag would leave it. */
function caret(area: HTMLTextAreaElement, start: number, end = start) {
  area.focus();
  area.setSelectionRange(start, end);
  fireEvent.select(area);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a chip under the reason box', () => {
  it('goes in at the caret, not on the end of the sentence', () => {
    const { area, handle, onChange } = show(' has no last name');
    caret(area, 0);
    handle.current!.insert('{PersonName.PersonNumber}');
    expect(onChange).toHaveBeenLastCalledWith('{PersonName.PersonNumber} has no last name');
    expect(area.value).toBe('{PersonName.PersonNumber} has no last name');
  });

  it('goes in over what was selected', () => {
    const { area, handle } = show('Person XXX has no last name');
    caret(area, 7, 10);
    handle.current!.insert('{PersonName.PersonNumber}');
    expect(area.value).toBe('Person {PersonName.PersonNumber} has no last name');
  });

  it('goes where the caret was after the box lost it', () => {
    const { area, handle } = show('Person  has no last name');
    caret(area, 7);
    screen.getByRole('button', { name: 'elsewhere' }).focus();
    handle.current!.insert('{PersonName.PersonNumber}');
    expect(area.value).toBe('Person {PersonName.PersonNumber} has no last name');
  });

  it('leaves the caret after the token, so the next one follows it', () => {
    const { area, handle } = show('');
    caret(area, 0);
    handle.current!.insert('{A}');
    handle.current!.insert(' and ');
    expect(area.value).toBe('{A} and ');
  });

  it('answers with the sentence as it now reads, for the save', () => {
    const { area, handle } = show('x');
    caret(area, 1);
    expect(handle.current!.insert('{A}')).toBe('x{A}');
  });
});

describe('the way it goes in', () => {
  it("asks the browser to type it, which is what keeps it on the browser's undo list", () => {
    const area = document.createElement('textarea');
    document.body.append(area);
    area.value = 'ab';
    const typed = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: typed, configurable: true });
    try {
      typeInto(area, '{A}', 1, 1);
      expect(typed).toHaveBeenCalledWith('insertText', false, '{A}');
      // Over exactly the range it was given.
      expect([area.selectionStart, area.selectionEnd]).toEqual([1, 1]);
    } finally {
      // jsdom has none of its own: take the stand-in away again.
      delete (document as { execCommand?: unknown }).execCommand;
      area.remove();
    }
  });
});
