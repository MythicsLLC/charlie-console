/* What the console's search looks through, and what it finds.
 *
 * One box for the whole console: the pages this account may open, and the
 * things on them that are worth finding by name - workspaces, rules, pods,
 * reports and users. Somebody who knows a pod is called ACME-UAT should not
 * have to remember that pods are under Administration.
 *
 * Pure, so what "matches" means and what order the answers come back in can
 * be read in a test rather than off a dropdown. The fetching and the keys
 * are `Search.tsx`'s; everything about what is in the list is here.
 */

import type { Role } from '../api/auth';
import type { Pod, Rule, UserRow, Workspace } from '../api/core';
import type { Report } from '../api/reports';
import { pagesFor, ROLE_NAMES, type PageDef } from './pages';

/** What a result is, which is also what the row in front of it reads. */
export type FoundKind = 'Page' | 'Workspace' | 'Rule' | 'Pod' | 'Report' | 'User';

/** The order the kinds sort in when nothing else separates them: a page is
 *  the cheapest thing to be wrong about, and the most likely thing meant by
 *  one word. */
const KIND_ORDER: FoundKind[] = ['Page', 'Workspace', 'Rule', 'Pod', 'Report', 'User'];

export interface Found {
  /** Unique within one list: the listbox's option ids are built from it. */
  id: string;
  kind: FoundKind;
  label: string;
  /** Where it lives, in a few words. Searched as well as shown: "acme uat"
   *  finds the workspace on the ACME-UAT pod. */
  hint: string;
  /** The page it opens. */
  to: string;
  /** What that page should put in front of the person on arrival, where the
   *  thing found is a record on it rather than the page itself (`useFound`).
   *  A workspace needs none: it has a route of its own. */
  find?: string;
}

/** Whether this account may open a page, by the only list that says so. */
const opens = (role: Role, id: string): boolean => pagesFor(role).some((page) => page.id === id);

/** The pages themselves, under the names this role is shown. */
export function pageItems(role: Role): Found[] {
  return pagesFor(role).map((page: PageDef) => ({
    id: `page-${page.id}`,
    kind: 'Page' as const,
    label: page.label(role),
    hint: page.group ?? '',
    to: page.path,
  }));
}

/** Which record lists are worth fetching for this account: the ones whose
 *  page it may open. Asking for the rest would be a 403 per keystroke on a
 *  box that is meant to be the quick way round. */
export function sourcesFor(role: Role): {
  workspaces: boolean;
  rules: boolean;
  pods: boolean;
  reports: boolean;
  users: boolean;
} {
  return {
    workspaces: opens(role, 'workspaces'),
    rules: opens(role, 'rules'),
    pods: opens(role, 'pods'),
    reports: opens(role, 'reports'),
    users: opens(role, 'users'),
  };
}

export interface Records {
  workspaces?: Workspace[];
  rules?: Rule[];
  pods?: Pod[];
  reports?: Report[];
  users?: UserRow[];
}

/** Everything there is to find, pages first. */
export function allItems(role: Role, records: Records): Found[] {
  const podName = new Map((records.pods ?? []).map((pod) => [pod.id, pod.name]));
  return [
    ...pageItems(role),
    // A workspace is the one record with a route of its own, so it opens on
    // itself rather than on the list it is in.
    ...(records.workspaces ?? []).map((ws) => ({
      id: `ws-${ws.id}`,
      kind: 'Workspace' as const,
      label: ws.name,
      hint: podName.get(ws.podId) ?? '',
      to: `/workspaces/${ws.id}`,
    })),
    ...(records.rules ?? []).map((rule) => ({
      id: `rule-${rule.id}`,
      kind: 'Rule' as const,
      label: rule.name,
      hint: rule.description,
      to: '/rules',
      find: rule.name,
    })),
    ...(records.pods ?? []).map((pod) => ({
      id: `pod-${pod.id}`,
      kind: 'Pod' as const,
      label: pod.name,
      hint: [pod.customer, pod.env].filter(Boolean).join(' · '),
      to: '/pods',
      find: pod.name,
    })),
    ...(records.reports ?? []).map((report) => ({
      id: `report-${report.id}`,
      kind: 'Report' as const,
      label: report.name,
      // The table it fills is what a rule reads it by, and the one thing
      // somebody is likely to know the name of when the report's own name
      // has gone.
      hint: report.tableName,
      to: '/reports',
      find: report.name,
    })),
    ...(records.users ?? []).map((user) => ({
      id: `user-${user.id}`,
      kind: 'User' as const,
      label: user.displayName || user.username,
      hint: [user.username, ROLE_NAMES[user.role]].filter(Boolean).join(' · '),
      to: '/users',
      find: user.username,
    })),
  ];
}

/** How well one word fits: the start of the name beats the start of a word
 *  in it, which beats anything else it is in. Zero is no fit at all, and one
 *  word that does not fit is the whole thing not fitting. */
function wordScore(item: Found, word: string): number {
  const label = item.label.toLowerCase();
  if (label.startsWith(word)) return 4;
  if (label.split(/[\s·_-]+/).some((part) => part.startsWith(word))) return 3;
  if (label.includes(word)) return 2;
  if (`${item.hint} ${item.kind}`.toLowerCase().includes(word)) return 1;
  return 0;
}

/** How well a result fits what was typed, or 0 for not at all. Every word
 *  has to fit something, in any order: "acme pod" finds the ACME-UAT pod
 *  without anybody typing them the way the row happens to read. */
export function score(item: Found, wanted: string): number {
  const words = wanted.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let total = 0;
  for (const word of words) {
    const fit = wordScore(item, word);
    if (!fit) return 0;
    total += fit;
  }
  return total;
}

/** The most this list shows at once. Past it the answer is not a longer
 *  list, it is another word in the box. */
export const SHOWN = 20;

export interface Results {
  found: Found[];
  /** How many more matched than `found` holds. */
  more: number;
}

/** What to show for what was typed: the best fits first, and within a tie
 *  the simpler kind and then alphabetical, so the order never wobbles
 *  between two runs of the same search. */
export function search(items: Found[], wanted: string): Results {
  if (!wanted.trim()) return { found: [], more: 0 };
  const scored = items
    .map((item) => ({ item, fit: score(item, wanted) }))
    .filter((row) => row.fit > 0)
    .sort(
      (a, b) =>
        b.fit - a.fit ||
        KIND_ORDER.indexOf(a.item.kind) - KIND_ORDER.indexOf(b.item.kind) ||
        a.item.label.localeCompare(b.item.label),
    );
  return { found: scored.slice(0, SHOWN).map((row) => row.item), more: Math.max(0, scored.length - SHOWN) };
}

/** The one before or after the highlighted row, wrapping at both ends: a
 *  list this short is quicker to come at from the bottom. */
export function stepped(found: Found[], at: number, by: number): number {
  if (!found.length) return 0;
  return (at + by + found.length) % found.length;
}
