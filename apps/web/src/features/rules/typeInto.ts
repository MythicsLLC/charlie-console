/* Text put into a textarea the way a keystroke puts it there.
 *
 * Its own module, beside the box that uses it, so the box's file exports
 * nothing but the box (fast refresh asks for that) and the tests can reach
 * this on its own. */

/** Put text into a textarea over `from`..`to` as typing would, so it lands
 *  on the browser's undo list. `insertText` is the one way to do that; where
 *  a browser has not got it (a test's DOM, mostly) the text goes in directly
 *  and React is told the way it is told about a keystroke. */
export function typeInto(area: HTMLTextAreaElement, text: string, from: number, to: number): string {
  area.focus();
  area.setSelectionRange(from, to);
  const typed = typeof document.execCommand === 'function' && document.execCommand('insertText', false, text);
  if (!typed) {
    area.setRangeText(text, from, to, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return area.value;
}
