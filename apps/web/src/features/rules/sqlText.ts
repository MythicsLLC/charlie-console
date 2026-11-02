/* The SQL a rule's box holds, as text: the wildcard it may carry, how a
 * query is cut into the pieces a box renders, and how what a box holds is
 * read back out of it.
 *
 * Here rather than in the editor beside it because none of it is a
 * component: it is what the editor is for, and what a test can check without
 * a browser to click in.
 */

/** What the chip stands for, and what it serializes back to. */
export const WILDCARD = '{component}';

/** As an author may type it: the case inside the braces, and a space either
 *  side of the word, are not worth refusing (the server reads it the same). */
const WILDCARD_RE = /\{\s*component\s*\}/gi;

/** Blocks a browser makes when Enter is pressed in a contenteditable. */
const BLOCKS = new Set(['DIV', 'P', 'LI', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/** The SQL a box holds, read back out of it: text as text, each chip as the
 *  wildcard, and the blocks and <br>s a browser leaves behind as newlines. */
export function serialize(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.nodeValue ?? '';
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      const token = child.dataset.token;
      if (token) {
        out += token;
        continue;
      }
      if (child.tagName === 'BR') {
        out += '\n';
        continue;
      }
      if (BLOCKS.has(child.tagName)) {
        // A block is a line of its own, so it starts one - even after
        // another block, because that is what an empty line is made of.
        if (out) out += '\n';
        // `<div><br></div>` is how a browser writes an empty line; the block
        // has already contributed its newline, so its lone <br> would double
        // it.
        const only = child.childNodes.length === 1 ? child.firstChild : null;
        if (!(only instanceof HTMLElement && only.tagName === 'BR')) walk(child);
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return out;
}

/** The pieces of a query: its text, and where the wildcard sits in it. Pure,
 *  so what the box renders can be checked without a browser. */
export function pieces(sql: string): { text: string; chip: boolean }[] {
  const out: { text: string; chip: boolean }[] = [];
  let at = 0;
  for (const match of sql.matchAll(WILDCARD_RE)) {
    const start = match.index;
    if (start > at) out.push({ text: sql.slice(at, start), chip: false });
    out.push({ text: WILDCARD, chip: true });
    at = start + match[0].length;
  }
  if (at < sql.length) out.push({ text: sql.slice(at), chip: false });
  return out;
}
