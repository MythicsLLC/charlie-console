/* What the product page is made of that is not markup: the three states of a
 * load as one shape, and the list of what a finished load leaves behind.
 * Both are here rather than beside the components, because the motion needs
 * the shapes too and a shape defined twice is a shape that drifts.
 *
 * A grid becomes a page becomes the pod it is sent to, and the argument of
 * the whole page is in that one object. Each is a single closed path on
 * purpose: MorphSVG will happily morph a path with five subpaths into one
 * with three, but what it does on the way there is a mess, and the mess is
 * the thing people remember.
 */

export const SHAPE = {
  /** A sheet: a square, squared off. */
  grid: 'M22 26 H98 V98 H22 Z',
  /** A file with its corner turned. */
  file: 'M34 14 H70 L92 36 V106 H34 Z',
  /** The pod: three lobes over a flat bottom. */
  cloud: 'M40 94 A23 23 0 0 1 40 48 A29 29 0 0 1 95 41 A21 21 0 0 1 95 94 Z',
} as const;

/** What is still here when somebody asks next March. */
export const KEPT = [
  { what: 'The workbook', said: 'exactly as the customer sent it' },
  { what: 'The .dat', said: 'and the checksum of what went up' },
  { what: 'Every rule that ran', said: 'and the records it held back' },
  { what: 'Oracle’s reply', said: 'message by message, record by record' },
];
