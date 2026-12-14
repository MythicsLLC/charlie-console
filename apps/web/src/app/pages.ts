/* Every page in the console, in nav order (§B3). Each declares the roles it
 * serves; the sidebar and the route guards both read this list, so a page is
 * added in one place. The API enforces the same roles independently. */

import {
  AiIcon,
  AuditIcon,
  CollectionIcon,
  DashboardIcon,
  HdlLibraryIcon,
  LogsIcon,
  OverviewIcon,
  PodsIcon,
  ReportsIcon,
  RulesIcon,
  RunsIcon,
  UsersIcon,
  WorkspaceIcon,
  type IconProps,
} from '@charlie/ui';
import type { ComponentType } from 'react';

import type { Role } from '../api/auth';
import { RESERVED, type Place } from '../lib/shortcuts';

export type NavGroup = 'Workspace' | 'Libraries' | 'Administration';

export interface PageDef {
  id: string;
  path: string;
  /** The sidebar's mark for this page, from the house icon set
   *  (`packages/ui/src/icons.tsx`). One per page, none shared. */
  icon: ComponentType<IconProps>;
  group: NavGroup | null;
  roles: readonly Role[];
  label: (role: Role) => string;
  /** One short sentence (§B5). */
  intro: (role: Role) => string;
  crumb: (role: Role, params: Record<string, string | undefined>) => string[];
  /** Roadmap phase that builds the page out (docs/PRODUCTION_PLAN.md §10). */
  phase: number;
}

const fixed = (text: string) => () => text;

export const PAGES: readonly PageDef[] = [
  {
    id: 'dashboard',
    path: '/dashboard',
    icon: DashboardIcon,
    group: null,
    roles: ['customer'],
    label: fixed('Dashboard'),
    intro: fixed('What was loaded into your pods, and how it went.'),
    crumb: () => ['Upload dashboard'],
    phase: 5,
  },
  {
    id: 'overview',
    path: '/overview',
    icon: OverviewIcon,
    group: null,
    roles: ['admin'],
    label: fixed('Overview'),
    intro: fixed('Where things stand across every pod and workspace.'),
    crumb: () => ['Overview'],
    phase: 1,
  },
  {
    id: 'workspaces',
    path: '/workspaces',
    icon: WorkspaceIcon,
    group: 'Workspace',
    roles: ['admin', 'analyst'],
    label: (role) => (role === 'admin' ? 'Workspaces' : 'My workspaces'),
    intro: (role) =>
      role === 'admin' ? 'Each pairs a pod with part of the HDL catalog.' : 'Open one to start working.',
    crumb: (role, params) => {
      const root = role === 'admin' ? 'Workspaces' : 'My workspaces';
      return params.id ? [root, `Workspace #${params.id}`] : [root];
    },
    phase: 1,
  },
  {
    id: 'runs',
    path: '/runs',
    icon: RunsIcon,
    group: 'Workspace',
    roles: ['admin', 'analyst'],
    label: fixed('Run history'),
    intro: (role) => (role === 'admin' ? 'Every validation run, newest first.' : 'Your validation runs.'),
    crumb: () => ['Run history'],
    phase: 3,
  },
  {
    id: 'audit',
    path: '/audit',
    icon: AuditIcon,
    group: 'Workspace',
    roles: ['admin', 'analyst'],
    label: fixed('Audit'),
    intro: fixed('Every push to a pod, and how it went.'),
    crumb: () => ['Audit'],
    phase: 5,
  },
  {
    id: 'logs',
    path: '/logs',
    icon: LogsIcon,
    group: 'Workspace',
    roles: ['admin', 'analyst'],
    label: fixed('Logs'),
    intro: fixed("Every call made to your pods' instances."),
    crumb: (_role, params) => (params.uploadId ? ['Logs', `Upload #${params.uploadId}`] : ['Logs']),
    phase: 4,
  },
  {
    id: 'rules',
    path: '/rules',
    icon: RulesIcon,
    group: 'Libraries',
    roles: ['admin', 'analyst'],
    label: fixed('Rule library'),
    intro: fixed('Checks that run before data loads. Tested and approved before use.'),
    crumb: () => ['Rule library'],
    phase: 3,
  },
  {
    id: 'reports',
    path: '/reports',
    icon: ReportsIcon,
    group: 'Libraries',
    roles: ['admin', 'analyst'],
    label: fixed('Report Library'),
    intro: fixed('BI Publisher reports, shared by every pod.'),
    crumb: () => ['Report Library'],
    phase: 4,
  },
  {
    id: 'collection-templates',
    path: '/collection-templates',
    icon: CollectionIcon,
    group: 'Libraries',
    roles: ['admin', 'analyst'],
    label: fixed('Data collection templates'),
    intro: fixed('The workbook each business object is collected in.'),
    crumb: () => ['Data collection templates'],
    phase: 1,
  },
  {
    id: 'hdl-library',
    path: '/hdl-library',
    icon: HdlLibraryIcon,
    group: 'Libraries',
    roles: ['admin'],
    label: fixed('HDL Library'),
    intro: fixed('Modules, business objects and components, with their template .dat files.'),
    crumb: () => ['HDL Library'],
    phase: 1,
  },
  {
    id: 'pods',
    path: '/pods',
    icon: PodsIcon,
    group: 'Administration',
    roles: ['admin', 'analyst'],
    label: fixed('Pods'),
    intro: (role) =>
      role === 'admin'
        ? 'Customer environments, and the reference data pulled from each.'
        : 'Load lookups and mandatory fields for your pods.',
    crumb: () => ['Pods'],
    phase: 1,
  },
  {
    id: 'users',
    path: '/users',
    icon: UsersIcon,
    group: 'Administration',
    roles: ['admin'],
    label: fixed('Users'),
    intro: fixed('Access is granted per workspace.'),
    crumb: () => ['Users'],
    phase: 1,
  },
  {
    id: 'ai',
    path: '/ai',
    icon: AiIcon,
    group: 'Administration',
    roles: ['admin'],
    label: fixed('AI assistant'),
    intro: fixed('Turns plain English into verified SQL.'),
    crumb: () => ['AI assistant'],
    phase: 3,
  },
];

export function pagesFor(role: Role): PageDef[] {
  return PAGES.filter((page) => page.roles.includes(role));
}

/** Where a role lands after sign-in: the first page it may open. */
export function homeFor(role: Role): string {
  const first = pagesFor(role)[0];
  if (!first) throw new Error(`No pages for role ${role}`);
  return first.path;
}

/** The letter each page answers to after `g`, worked out from the labels
 *  this role actually sees rather than written down a second time: the first
 *  letter of a word in the label that nothing above it has taken, then any
 *  letter of it, and if even that is gone the page keeps its sidebar row and
 *  no key. Deterministic, so the letter for a page is the same every visit,
 *  and `g` lists them anyway (`lib/ShortcutsProvider`). */
export function goKeys(role: Role): Place[] {
  const taken = new Set(RESERVED);
  const places: Place[] = [];
  for (const page of pagesFor(role)) {
    const label = page.label(role);
    const letters = [
      // Initials first: `Run history` is r, and `HDL Library` is h.
      ...label.split(/\s+/).map((word) => word.charAt(0)),
      ...label,
    ]
      .map((letter) => letter.toLowerCase())
      .filter((letter) => letter >= 'a' && letter <= 'z');
    const key = letters.find((letter) => !taken.has(letter));
    if (!key) continue;
    taken.add(key);
    places.push({ key, label, path: page.path });
  }
  return places;
}

export interface NavSection {
  group: NavGroup | null;
  pages: PageDef[];
}

/** Consecutive pages sharing a group form one section. Group labels only
 *  earn their space when there is more than one group. */
export function navSections(role: Role): { sections: NavSection[]; showLabels: boolean } {
  const sections: NavSection[] = [];
  for (const page of pagesFor(role)) {
    const last = sections[sections.length - 1];
    if (last && last.group === page.group) last.pages.push(page);
    else sections.push({ group: page.group, pages: [page] });
  }
  const groups = new Set(sections.map((s) => s.group).filter(Boolean));
  return { sections, showLabels: groups.size > 1 };
}

export const ROLE_NAMES: Record<Role, string> = {
  admin: 'Administrator',
  analyst: 'Analyst',
  customer: 'Customer',
};
