/* Every key in the console, written down.
 *
 * The `?` card is the live one: it asks the page in front of you what it has
 * registered and says what each key would act on right now ("Clone Person
 * Number Required"). It can only speak for the page you are on.
 *
 * This is the other half - the one you read before you are there, from the
 * sidebar. It is written down rather than collected, because a key's wording
 * here has to stand without a page under it ("the rule in front of you"
 * rather than that rule's name). So: a key added to a page goes here too.
 * What keeps that honest is that the two are shown together - the reference
 * puts this page's live keys above the written list, where a page that had
 * quietly grown a key would not match what it says about itself.
 */

import type { Role } from '../api/auth';
import { pagesFor } from '../app/pages';

export interface KeyNote {
  /** As it is pressed, for reading: `1`–`8` is one row, not eight. */
  press: string;
  does: string;
}

export interface PageNotes {
  /** The page, in the words of its own heading. */
  where: string;
  /** Its id in `app/pages.ts`, or null for somewhere that is not a page of
   *  its own - a workspace you have opened is inside Workspaces. */
  pageId: string | null;
  /** Who can get there, where that is not simply the page's own roles. */
  roles?: readonly Role[];
  notes: KeyNote[];
}

export const KEYMAP: readonly PageNotes[] = [
  {
    where: 'Overview',
    pageId: 'overview',
    notes: [{ press: 'r', does: 'Open the newest run' }],
  },
  {
    where: 'Dashboard',
    pageId: 'dashboard',
    notes: [
      { press: 'x', does: 'Export CSV' },
      { press: 'r', does: 'Turn the chart through 7, 14 and 30 days' },
      { press: 'a', does: 'Show every pod again' },
    ],
  },
  {
    where: 'Workspaces',
    pageId: 'workspaces',
    notes: [
      { press: 'n', does: 'New workspace (administrators)' },
      { press: 'o', does: 'Open the one at the top of the list' },
    ],
  },
  {
    where: 'A workspace you have opened',
    pageId: null,
    roles: ['admin', 'analyst'],
    notes: [
      { press: 'b', does: 'Back a step' },
      { press: 'n', does: 'On to the next step' },
      { press: '1–8', does: 'Straight to that step' },
      { press: 'u', does: 'Upload the business object’s workbook' },
      { press: 'j', does: 'The next component in the tree' },
      { press: 'k', does: 'The one before it' },
      { press: 'e', does: 'Edit what the workspace loads (administrators)' },
    ],
  },
  {
    where: 'Run history',
    pageId: 'runs',
    notes: [{ press: 'r', does: 'Open the newest run' }],
  },
  {
    where: 'Audit',
    pageId: 'audit',
    notes: [
      { press: '/', does: 'Filter the pushes' },
      { press: 'x', does: 'Export CSV' },
    ],
  },
  {
    where: 'Logs',
    pageId: 'logs',
    notes: [
      { press: '/', does: 'Filter the calls' },
      { press: 'e', does: 'Errors only, and back again' },
    ],
  },
  {
    where: 'Rule library',
    pageId: 'rules',
    notes: [
      { press: 'n', does: 'Add a rule' },
      { press: 'i', does: 'Import rules from a file' },
      { press: '/', does: 'Search the rules' },
      { press: 't', does: 'Run test on the rule in front of you' },
      { press: 'c', does: 'Clone it' },
      { press: 'e', does: 'Edit it' },
    ],
  },
  {
    where: 'Report Library',
    pageId: 'reports',
    notes: [
      { press: 'n', does: 'Add report (administrators)' },
      { press: '/', does: 'Filter the reports' },
    ],
  },
  {
    where: 'Data collection templates',
    pageId: 'collection-templates',
    notes: [
      { press: '/', does: 'Filter the business objects' },
      { press: 'w', does: 'Show the ones still waiting for a template' },
    ],
  },
  {
    where: 'HDL Library',
    pageId: 'hdl-library',
    notes: [
      { press: '/', does: 'Search the catalog' },
      { press: 'm', does: 'New module' },
      { press: 'b', does: 'New business object in the open module' },
      { press: 'n', does: 'New component in the open business object' },
      { press: 'e', does: 'Rename what is selected' },
      { press: 't', does: 'The selected component’s golden template' },
      { press: 's', does: 'Hide or show the catalog' },
    ],
  },
  {
    where: 'Pods',
    pageId: 'pods',
    notes: [{ press: 'n', does: 'Add pod (administrators)' }],
  },
  {
    where: 'Users',
    pageId: 'users',
    notes: [{ press: 'n', does: 'Add user' }],
  },
  {
    where: 'AI assistant',
    pageId: 'ai',
    notes: [
      { press: 'n', does: 'Add model' },
      { press: '/', does: 'Filter the models' },
    ],
  },
];

/** The written keys this account could actually use, leaving out the page it
 *  is already looking at - that page answers for itself, live, above. A
 *  reference that listed Users to an analyst would be offering keys to a
 *  page they cannot open. */
export function writtenFor(role: Role, except: string | null = null): PageNotes[] {
  const mine = new Set(pagesFor(role).map((page) => page.id));
  // `except` of null means nothing is being left out - not "the one whose
  // pageId is null", which is the workspace you have opened.
  const skipped = (page: PageNotes) => except !== null && page.pageId === except;
  return KEYMAP.filter(
    (page) =>
      !skipped(page) && (page.roles ? page.roles.includes(role) : page.pageId !== null && mine.has(page.pageId)),
  );
}
