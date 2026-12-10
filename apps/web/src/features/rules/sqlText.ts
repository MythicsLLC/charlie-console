/* The SQL a rule's box holds, as text: the braced names it may carry, how a
 * query is cut into the pieces a box renders, and how what a box holds is
 * read back out of it.
 *
 * Here rather than in the editor beside it because none of it is a
 * component: it is what the editor is for, and what a test can check without
 * a browser to click in.
 *
 * Two things are written in braces and neither is SQL: `{component}`, the
 * table holding the rows being validated, and a rule's bind variables - the
 * values it compares against. Both are chips in the box for the same reason:
 * written as text, deleting one brace leaves `{component` or `{HireCodes`,
 * which stands for nothing, parses as a syntax error, and says so only when
 * the rule is saved.
 */

/** What the wildcard chip stands for, and what it serializes back to. */
export const WILDCARD = '{component}';
export const WILDCARD_NAME = 'component';

/** The table a run builds from every lookup report the pod has loaded, in one
 *  shape whatever headers those reports came back under
 *  (`charlie.services.rule_schema.ATTRIBUTE_LOOKUPS`). Named here because the
 *  console points authors at it in more than one place, and a table name
 *  spelt twice is a table name that drifts. */
export const LOOKUP_TABLE = 'ref_attribute_lookup';

/** A braced name, as an author may type it: the case inside the braces, and
 *  a space either side of the word, are not worth refusing (the server reads
 *  it the same). */
const BRACED = /\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}/g;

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
        // Not the box's own last-line holder (`data-tail`): that one stands
        // for nothing the author typed, only for a line to type on.
        if (!child.dataset.tail) out += '\n';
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

/** One piece of a query: a run of text, or a chip standing for a braced name.
 *  A chip carries what it serializes back to, which is the name spelt as it
 *  was declared rather than as it happened to be typed. */
export interface Piece {
  text: string;
  chip: boolean;
  /** Only on a chip: what `serialize` reads it back out as. */
  token?: string;
  /** Only on a chip: the wildcard is a table, a bind is a value. */
  kind?: 'wildcard' | 'bind';
}

/** The pieces of a query: its text, and where a braced name sits in it. Pure,
 *  so what the box renders can be checked without a browser.
 *
 *  `binds` names the rule's bind variables, as they were declared. A brace
 *  naming none of them, and not the wildcard, stays text on purpose: a
 *  misspelt `{HireCode}` has to read as the mistake it is, and be refused by
 *  the save, rather than look exactly as right as the name that works.
 */
export function pieces(sql: string, binds: readonly string[] = []): Piece[] {
  const declared = new Map(binds.filter(Boolean).map((name) => [name.toLowerCase(), name]));
  const out: Piece[] = [];
  let at = 0;
  for (const match of sql.matchAll(BRACED)) {
    const key = match[1]!.toLowerCase();
    const bind = declared.get(key);
    if (key !== WILDCARD_NAME && bind === undefined) continue;
    const start = match.index;
    if (start > at) out.push({ text: sql.slice(at, start), chip: false });
    const token = bind === undefined ? WILDCARD : `{${bind}}`;
    out.push({ text: token, chip: true, token, kind: bind === undefined ? 'wildcard' : 'bind' });
    at = start + match[0].length;
  }
  if (at < sql.length) out.push({ text: sql.slice(at), chip: false });
  return out;
}
