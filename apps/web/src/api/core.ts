/* Phase 1 data: pods, catalog, workspaces, users, rules, overview.
 * Types mirror apps/api/charlie/schemas/core.py (camelCase on the wire). */

import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';

import type { Role } from './auth';
import { api, withBase } from './client';

// ------------------------------------------------------------------- types
export type PodEnv = 'Production' | 'UAT' | 'Test' | 'Development';
export type PodStatus = 'Not tested' | 'Connected' | 'Unreachable' | 'Rejected';

export interface Pod {
  id: number;
  name: string;
  customer: string;
  env: PodEnv;
  baseUrl: string;
  serviceAccount: string;
  /** Whether a password is stored; the password itself is never sent. */
  secretSet: boolean;
  secretSetAt: string | null;
  secretSetBy: string;
  status: PodStatus;
  checkedAt: string | null;
  /** What the last Test found, in a sentence. */
  checkDetail: string;
  checkedBy: string;
  workspaceCount: number;
  canLoad: boolean;
  /** The HDL Library modules this environment runs, by id and by name.
   *  Empty means nobody has said which, not that it runs none. */
  moduleIds: number[];
  moduleNames: string[];
  /** The Report Library reports this pod loads from. The pod's own dialog
   *  offers these and no others. */
  reportIds: number[];
}

export interface PodInput {
  name?: string;
  customer: string;
  env: PodEnv;
  baseUrl: string;
  serviceAccount: string;
  moduleIds: number[];
  reportIds?: number[];
}

/** The golden template a component's attributes came from. */
export interface TemplateSummary {
  fileName: string;
  attributeCount: number;
  uploadedAt: string;
}

export interface Component {
  id: number;
  name: string;
  mandatory: boolean;
  parentId: number | null;
  workspaceCount: number;
  ruleCount: number;
  attributeCount: number;
  template: TemplateSummary | null;
}

/** What uploading a golden template did, including the attributes it changed. */
export interface TemplateSaved {
  componentId: number;
  fileName: string;
  attributeCount: number;
  recordCount: number;
  uploadedBy: string;
  uploadedAt: string;
  added: string[];
  removed: string[];
}

export interface BusinessObject {
  id: number;
  name: string;
  components: Component[];
}

export interface Module {
  id: number;
  name: string;
  businessObjects: BusinessObject[];
}

/**
 * Where a workspace's customer rows are held. Administrators only: inside a
 * workspace a table is `"PersonName"` and the schema is never shown, so
 * the list of workspaces is the one place the identifier belongs.
 */
export interface WorkspaceStorage {
  schemaName: string;
  tables: number;
  rows: number;
}

export interface Workspace {
  id: number;
  name: string;
  podId: number;
  componentIds: number[];
  memberIds: number[];
  ruleCount: number;
  /** Component id -> how many rules are attached to it here. */
  rulesByComponent: Record<string, number>;
  /** What this customer's dates are written as, as the dropdown beside the
   *  workbook upload offers it. Empty: nobody has said, and each date column
   *  settles its own order from its values. */
  dateFormat: string;
  createdAt: string;
  /** Null for an analyst. */
  storage: WorkspaceStorage | null;
}

export interface WorkspaceSaved extends Workspace {
  copiedRules: number;
  droppedRules: number;
  /** Components that left the structure, and the staged rows that went with
   *  them: a removal destroys what the workspace held for the component. */
  removedComponents: number;
  droppedRows: number;
  /** Components asked for and not taken, by name: no template in the HDL
   *  Library, so there is nothing for a workspace to load. */
  skippedComponents: string[];
}

export interface WorkspaceInput {
  name: string;
  podId: number;
  componentIds: number[];
  memberIds: number[];
  cloneFrom?: number;
  dateFormat?: string;
}

/** One entry in the dropdown beside the workbook upload. The id is what the
 *  server stores and reads by; the label is what it says, with an example of
 *  the 31st of December 2024 written that way. */
export interface DateFormat {
  id: string;
  label: string;
}

/** Said nothing: each date column is read from its own values, which settles
 *  day-first against month-first for any column holding one date that only
 *  reads one way, and falls back to day first for one that does not. This is
 *  also the answer for a workbook whose columns do not agree on a separator,
 *  because every stated format below is read exactly as written. */
export const DATE_FORMAT_UNSET: DateFormat = { id: '', label: 'Work it out from the file' };

/** The date formats the console reads a customer's workbook with, grouped by
 *  the only thing a separator cannot tell you: which part comes first. Each
 *  is read as given and no other way, so a date written with a different
 *  separator is reported rather than read a second way round. Mirrors
 *  `transform.DATE_PATTERNS` on the server, in the same order. */
export const DATE_FORMATS: { group: string; options: DateFormat[] }[] = [
  {
    group: 'Day first',
    options: [
      { id: 'DD/MM/YYYY', label: 'DD/MM/YYYY — 31/12/2024' },
      { id: 'DD-MM-YYYY', label: 'DD-MM-YYYY — 31-12-2024' },
      { id: 'DD.MM.YYYY', label: 'DD.MM.YYYY — 31.12.2024' },
      { id: 'DDMMYYYY', label: 'DDMMYYYY — 31122024' },
    ],
  },
  {
    group: 'Month first',
    options: [
      { id: 'MM/DD/YYYY', label: 'MM/DD/YYYY — 12/31/2024' },
      { id: 'MM-DD-YYYY', label: 'MM-DD-YYYY — 12-31-2024' },
      { id: 'MM.DD.YYYY', label: 'MM.DD.YYYY — 12.31.2024' },
      { id: 'MMDDYYYY', label: 'MMDDYYYY — 12312024' },
    ],
  },
  {
    group: 'Year first',
    options: [
      { id: 'YYYY-MM-DD', label: 'YYYY-MM-DD — 2024-12-31' },
      { id: 'YYYY/MM/DD', label: 'YYYY/MM/DD — 2024/12/31' },
      { id: 'YYYY.MM.DD', label: 'YYYY.MM.DD — 2024.12.31' },
      { id: 'YYYYMMDD', label: 'YYYYMMDD — 20241231' },
    ],
  },
  {
    /* Dec and December both read, so each of these covers the month
       abbreviated and the month spelt out. */
    group: 'Month named',
    options: [
      { id: 'DD-MON-YYYY', label: 'DD-MON-YYYY — 31-Dec-2024' },
      { id: 'DD/MON/YYYY', label: 'DD/MON/YYYY — 31/Dec/2024' },
      { id: 'DD MON YYYY', label: 'DD MON YYYY — 31 Dec 2024' },
      { id: 'MON-DD-YYYY', label: 'MON-DD-YYYY — Dec-31-2024' },
      { id: 'MON DD, YYYY', label: 'MON DD, YYYY — Dec 31, 2024' },
    ],
  },
];

export interface UserRow {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: Role;
  active: boolean;
  ssoLinked: boolean;
  /** Invited through Clerk and not yet arrived. */
  invited: boolean;
  workspaceIds: number[];
  loadPodIds: number[];
  customerPodIds: number[];
}

export interface UserInput {
  username: string;
  email: string;
  displayName?: string;
  role: Role;
  workspaceIds: number[];
  loadPodIds: number[];
  customerPodIds: number[];
}

export type UserPatch = Partial<Omit<UserInput, 'username' | 'email'>> & { active?: boolean };

export type RuleStatus = 'draft' | 'configured' | 'approved';

/** What a rule's findings mean: an error stops the load, a warning does not. */
export type RuleSeverity = 'error' | 'warning';

/**
 * How wide a rule reaches. 'component' is one component's own table;
 * 'business_object', 'module' and 'global' are written over `staging`, the
 * component being validated, and run wherever their columns are loaded.
 * 'common' is the built-in kind, generated per component.
 */
export type RuleScope = 'component' | 'business_object' | 'module' | 'global' | 'common';

export interface Rule {
  id: number;
  name: string;
  description: string;
  scope: RuleScope;
  kind: string;
  componentId: number | null;
  businessObjectId: number | null;
  moduleId: number | null;
  sql: string;
  /** The values its SQL names, each with what it is for and the value it was
   *  created with. A workspace's attachment may say something else for its own
   *  validations; the rule itself is untouched by that. */
  binds: RuleBind[];
  severity: RuleSeverity;
  /** Whether a record this rule flags still goes into the .dat. */
  includeInDat: boolean;
  /** Why it failed, with `{AttributeName}` filled in per flagged record. */
  reason: string;
  generatedBy: string;
  status: RuleStatus;
  authorId: number | null;
  authorName: string;
  reviewedBy: string;
  reviewNote: string;
  /** When it last passed a test, who ran it, and the workspace whose rows it
   *  read — empty for a test against the empty tables its schema describes,
   *  and null for a rule nobody has tested since its SQL last changed. */
  testedAt: string | null;
  testedBy: string;
  testedWorkspaceId: number | null;
  testedWorkspaceName: string;
  usage: number;
  updatedAt: string;
}

/** One thing that happened to a rule, from the audit trail: a test, an
 *  approval, a send-back. `workspace` is empty for a test against the empty
 *  tables the rule's schema describes. */
export interface RuleEvent {
  id: number;
  at: string;
  by: string;
  action: string;
  workspace: string;
  status: string;
  note: string;
}

/** Where a rule is attached: a component of a workspace. An analyst sees the
 *  workspaces they are a member of, so this can be shorter than `usage`. */
export interface RuleUsage {
  workspaceId: number;
  workspaceName: string;
  componentId: number;
  componentName: string;
  active: boolean;
}

/* A bind variable: the value a rule compares against, named in its SQL in
 * braces beside `{component}` rather than typed into the query.
 *
 * One customer's word for a hire is not the next one's, and copying the rule
 * to change that word is two rules to approve and one to forget. So the word
 * is a parameter: `kind` says how the value is read - text becomes a quoted
 * literal, a number goes in bare, a list becomes the quoted items an
 * `IN ({Codes})` is written around - and it is always a literal, never SQL. */
export type BindKind = 'text' | 'number' | 'list';

export interface RuleBind {
  name: string;
  /** What it is for, in the author's words. Shown wherever its value is. */
  description: string;
  kind: BindKind;
  /** The value configured at creation: what the rule runs with unless this
   *  workspace, or this one test, says otherwise. */
  value: string;
}

/** Values for one validation, by bind name. A name the rule does not have is
 *  refused rather than ignored. */
export type BindValues = Record<string, string>;

export interface RuleInput {
  name: string;
  description: string;
  /** Defaults to one component, which was the only level there was. */
  scope?: RuleScope;
  componentId?: number | null;
  businessObjectId?: number | null;
  moduleId?: number | null;
  sql: string;
  /** The whole set, as the editor holds it: a bind left out of this list is
   *  taken off the rule. Unsent on a patch, the rule keeps the ones it has. */
  binds?: RuleBind[];
  /** 'claude' when the SQL assistant wrote it. */
  generatedBy?: 'manual' | 'claude';
  severity?: RuleSeverity;
  includeInDat?: boolean;
  reason?: string;
}

export interface RuleCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  tables: string[];
  status: RuleStatus;
  /** Filled when the rule was tried against a workspace's staged rows: what
   *  it read, what it flagged, and the first of the records it flagged. */
  workspaceName: string;
  component: string;
  /** Rows transformed on the way in, for a component that had none staged. */
  transformed: number;
  records: number;
  flagged: number;
  columns: string[];
  sample: string[][];
  /** There were more flagged records than `sample` holds. */
  capped: boolean;
}

/** Where to try a rule. Without a workspace it runs against empty copies of
 *  the tables it names; with one, against that workspace's own rows. */
export interface RuleTrial {
  workspaceId?: number;
  componentId?: number;
  /** What to use for the rule's bind variables, just for this test. Nothing
   *  is saved: trying a rule with another customer's codes is a question
   *  about the rule, not a change to it. */
  binds?: BindValues;
}

/* ------------------------------------------------------- rules as a file
 * A library of checks is work, and work that lives only in one console
 * cannot be reviewed in a pull request, kept in Git, or carried to the next
 * project. These are the shapes that travel: a rule's own text, and the
 * catalog names that say what it is written for - never an id, which would
 * land at the other end on whatever happened to be numbered that.
 */

/** One rule as a file carries it. `author` and `status` are what it was
 *  where it came from, written so a person can read the file; nothing is
 *  read back from them - an import is always a draft of its importer. */
export interface RulePortable {
  name: string;
  description: string;
  scope: RuleScope;
  /** Its reach, in the catalog's own words: the module for a module rule,
   *  the module and business object for a business object's, all three for
   *  one component's, and none of them for a rule written for any. */
  module: string;
  businessObject: string;
  component: string;
  sql: string;
  binds: RuleBind[];
  severity: RuleSeverity;
  includeInDat: boolean | null;
  reason: string;
  generatedBy: 'manual' | 'claude';
  author: string;
  status: string;
}

/** What importing one rule would do.
 *
 *  `new` it is not here; `renamed` the name is taken by a different rule, so
 *  the copy is marked; `duplicate` the library already holds it exactly as
 *  the file has it; `unknown` it is written for something this catalog does
 *  not have; `invalid` its SQL, reason or variables are refused here. */
export type ImportVerdict = 'new' | 'renamed' | 'duplicate' | 'unknown' | 'invalid';

/** Whether a verdict is one the import can act on. The other three are
 *  explained in the dialog and left alone. */
export const canImport = (verdict: ImportVerdict): boolean => verdict === 'new' || verdict === 'renamed';

export interface RuleImportItem {
  /** Its place in the file: what the dialog ticks, since two rules in one
   *  file may share a name. */
  index: number;
  rule: RulePortable;
  verdict: ImportVerdict;
  /** The name it would be created under: its own, or a free one. */
  name: string;
  /** Why it was renamed, what is missing, what the SQL check said. */
  note: string;
  /** What it is written for, as this catalog names it. */
  reach: string;
}

/** What one file holds, read against this catalog and this library. */
export interface RuleImportPlan {
  fileName: string;
  exportedAt: string | null;
  exportedBy: string;
  rules: RuleImportItem[];
}

export interface RuleSkipped {
  name: string;
  reason: string;
}

export interface RuleImportResult {
  created: Rule[];
  skipped: RuleSkipped[];
}

/** What approving or deleting a tickful of rules did, and what it left
 *  alone. The same shape as an import's answer, for the same reason: a
 *  refusal over one rule tells nobody what happened to the other eleven. */
export interface RuleBulkResult {
  /** The names, in the order they were sent. */
  done: string[];
  skipped: RuleSkipped[];
}

export interface Overview {
  workspaces: number;
  pods: number;
  podsWithoutCredentials: number;
  rules: number;
  rulesUnused: number;
  rulesAwaitingApproval: number;
  runs: number;
}

// -------------------------------------------------------------------- keys
export const keys = {
  pods: ['pods'] as const,
  catalog: ['catalog'] as const,
  workspaces: ['workspaces'] as const,
  users: ['users'] as const,
  rules: ['rules'] as const,
  overview: ['overview'] as const,
};

/** A mutation that refreshes the given queries once it succeeds. */
function useChange<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>, invalidates: QueryKey[]) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidates.map((queryKey) => client.invalidateQueries({ queryKey })));
    },
  });
}

// ------------------------------------------------------------------ reads
/* The library lists. Each takes `enabled`, for the one caller that asks for
 * them speculatively: the console's search fetches nothing until somebody
 * opens it, and then only the lists whose page this account may open. */
export const usePods = (enabled = true) =>
  useQuery({ queryKey: keys.pods, queryFn: () => api<Pod[]>('/api/pods'), enabled });
export const useCatalog = () => useQuery({ queryKey: keys.catalog, queryFn: () => api<Module[]>('/api/catalog') });
export const useWorkspaces = (enabled = true) =>
  useQuery({ queryKey: keys.workspaces, queryFn: () => api<Workspace[]>('/api/workspaces'), enabled });
export const useUsers = (enabled = true) =>
  useQuery({ queryKey: keys.users, queryFn: () => api<UserRow[]>('/api/users'), enabled });
export const useRules = (enabled = true) =>
  useQuery({ queryKey: keys.rules, queryFn: () => api<Rule[]>('/api/rules'), enabled });
export const useOverview = () => useQuery({ queryKey: keys.overview, queryFn: () => api<Overview>('/api/overview') });

// ------------------------------------------------------------------- pods
const podsChanged = [keys.pods, keys.overview];
export const useCreatePod = () =>
  useChange((body: PodInput) => api<Pod>('/api/pods', { method: 'POST', body }), podsChanged);
export const useUpdatePod = () =>
  useChange(
    ({ id, ...body }: Partial<PodInput> & { id: number }) => api<Pod>(`/api/pods/${id}`, { method: 'PATCH', body }),
    podsChanged,
  );
export const useDeletePod = () =>
  useChange((id: number) => api<void>(`/api/pods/${id}`, { method: 'DELETE' }), podsChanged);
export const useTestPod = () =>
  useChange((id: number) => api<Pod>(`/api/pods/${id}/test`, { method: 'POST' }), [keys.pods]);
export const useSetPodSecret = () =>
  useChange(
    ({ id, password }: { id: number; password: string }) =>
      api<Pod>(`/api/pods/${id}/secret`, { method: 'PUT', body: { password } }),
    podsChanged,
  );
export const useClearPodSecret = () =>
  useChange((id: number) => api<Pod>(`/api/pods/${id}/secret`, { method: 'DELETE' }), podsChanged);

// ---------------------------------------------------------------- catalog
const catalogChanged = [keys.catalog];
const tree = (path: string, method: string, body?: unknown) => api<Module[]>(path, { method, body });

/** Upload a component's golden .dat; its attributes become the catalog's. */
export const useUploadTemplate = () =>
  useChange(({ componentId, file }: { componentId: number; file: File }) => {
    const body = new FormData();
    body.append('file', file);
    return api<TemplateSaved>(`/api/catalog/components/${componentId}/template`, { method: 'PUT', body });
  }, catalogChanged);

export const useCatalogChange = () =>
  useChange(
    ({ path, method, body }: { path: string; method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown }) =>
      tree(path, method, body),
    catalogChanged,
  );

// ------------------------------------------------------------- workspaces
const workspacesChanged = [
  keys.workspaces,
  keys.catalog,
  keys.pods,
  keys.overview,
  keys.users,
  keys.rules,
  // Changing the date format sends every component back through Transform,
  // and the journey is what says so.
  ['journey'] as const,
];
export const useCreateWorkspace = () =>
  useChange(
    (body: WorkspaceInput) => api<WorkspaceSaved>('/api/workspaces', { method: 'POST', body }),
    workspacesChanged,
  );
export const useUpdateWorkspace = () =>
  useChange(
    ({ id, ...body }: Partial<WorkspaceInput> & { id: number }) =>
      api<WorkspaceSaved>(`/api/workspaces/${id}`, { method: 'PATCH', body }),
    workspacesChanged,
  );
export const useDeleteWorkspace = () =>
  useChange((id: number) => api<void>(`/api/workspaces/${id}`, { method: 'DELETE' }), workspacesChanged);

// ------------------------------------------------------------------ users
const usersChanged = [keys.users, keys.workspaces, keys.pods];
export const useCreateUser = () =>
  useChange((body: UserInput) => api<UserRow>('/api/users', { method: 'POST', body }), usersChanged);
export const useUpdateUser = () =>
  useChange(
    ({ id, ...body }: UserPatch & { id: number }) => api<UserRow>(`/api/users/${id}`, { method: 'PATCH', body }),
    usersChanged,
  );
export const useDeleteUser = () =>
  useChange((id: number) => api<void>(`/api/users/${id}`, { method: 'DELETE' }), usersChanged);
/** Send the invitation again, for the mail that never arrived. */
export const useResendInvite = () =>
  useChange((id: number) => api<UserRow>(`/api/users/${id}/invite`, { method: 'POST' }), usersChanged);

// ------------------------------------------------------------------ rules
const rulesChanged = [keys.rules, keys.catalog, keys.overview];
// A test, an approval or a send-back is a line in a rule's history, and
// attaching one changes where it is used, so both are refreshed with it.
const ruleAside = [['rule-history'] as const, ['rule-usage'] as const];
export const useCreateRule = () =>
  useChange((body: RuleInput) => api<Rule>('/api/rules', { method: 'POST', body }), rulesChanged);
export const useUpdateRule = () =>
  useChange(
    ({ id, ...body }: Partial<RuleInput> & { id: number }) => api<Rule>(`/api/rules/${id}`, { method: 'PATCH', body }),
    rulesChanged,
  );
/* What the library shows about a rule besides the rule itself. Both are
 * fetched for the selected rule alone - the list carries hundreds of rules
 * and neither belongs in it - and both are read-only. */
export const useRuleHistory = (id: number | null) =>
  useQuery({
    queryKey: ['rule-history', id] as const,
    queryFn: () => api<RuleEvent[]>(`/api/rules/${id}/history`),
    enabled: id !== null,
  });
export const useRuleUsage = (id: number | null) =>
  useQuery({
    queryKey: ['rule-usage', id] as const,
    queryFn: () => api<RuleUsage[]>(`/api/rules/${id}/usage`),
    enabled: id !== null,
  });

export const useDeleteRule = () =>
  useChange((id: number) => api<void>(`/api/rules/${id}`, { method: 'DELETE' }), rulesChanged);
export const useTestRule = () =>
  useChange(
    ({ id, ...where }: RuleTrial & { id: number }) =>
      api<RuleCheck>(`/api/rules/${id}/test`, { method: 'POST', body: where }),
    [...rulesChanged, ...ruleAside],
  );
export const useApproveRule = () =>
  useChange(
    ({ id, note = '' }: { id: number; note?: string }) =>
      api<Rule>(`/api/rules/${id}/approve`, { method: 'POST', body: { note } }),
    [...rulesChanged, ...ruleAside],
  );

/* Several at once, from the ticks in the library. One call rather than one
 * per rule: the server does them in a transaction, records each in the audit
 * on its own, and answers with what it could not do - which is the part the
 * console has to repeat back. */
export const useApproveRules = () =>
  useChange(
    ({ ids, note = '' }: { ids: number[]; note?: string }) =>
      api<RuleBulkResult>('/api/rules/approve', { method: 'POST', body: { ids, note } }),
    [...rulesChanged, ...ruleAside],
  );
export const useDeleteRules = () =>
  useChange(
    (ids: number[]) =>
      api<RuleBulkResult>(`/api/rules?${ids.map((id) => `ids=${id}`).join('&')}`, { method: 'DELETE' }),
    [...rulesChanged, ...ruleAside],
  );
export const useRejectRule = () =>
  useChange(
    ({ id, note }: { id: number; note: string }) =>
      api<Rule>(`/api/rules/${id}/reject`, { method: 'POST', body: { note } }),
    [...rulesChanged, ...ruleAside],
  );

/* Rules as a file.
 *
 * The export is a link, not a fetch: the browser downloads it with the
 * session cookie and nothing in the page has to hold a blob (the audit
 * CSVs are taken the same way). The import is two calls - what the file
 * would do, and then the rules somebody ticked - because an import that
 * only reported itself afterwards would be one nobody could check first. */
export const rulesExportUrl = (ids: number[]): string =>
  withBase(`/api/rules/export?${ids.map((id) => `ids=${id}`).join('&')}`);

/** What the file is called, said here as well as in the header the server
 *  sends with it. The browser prefers a same-origin link's own `download`
 *  name, so the one thing that cannot happen is a file arriving called
 *  `export.txt` because something in between dropped the header. It is the
 *  same name `charlie.services.rule_bundle.filename` builds. */
export const rulesExportName = (count: number, when: Date = new Date()): string => {
  const day = [
    when.getFullYear(),
    String(when.getMonth() + 1).padStart(2, '0'),
    String(when.getDate()).padStart(2, '0'),
  ].join('-');
  return `charlie-rules-${count}-${day}.json`;
};

/* The library as a spreadsheet, which is a different file for a different
 * reader.
 *
 * The bundle above is for another console: JSON, exact, and read back in by
 * the importer. This one is for the person who has to work through four
 * hundred checks and record which have been tried - one sheet, the catalog's
 * own names in the first columns so it sorts and filters without a formula,
 * and four empty columns at the end that belong to whoever is testing.
 *
 * No ids means the whole library, because a tracker of some of it tracks
 * nothing. Ids are taken so one rule, or a ticked handful, can be had on
 * their own. */
export const rulesSheetUrl = (ids?: number[]): string =>
  withBase(ids?.length ? `/api/rules/export.xlsx?${ids.map((id) => `ids=${id}`).join('&')}` : '/api/rules/export.xlsx');

/** What that file is called: the same name
 *  `charlie.services.rule_sheet.filename` builds, said here too because the
 *  browser prefers a same-origin link's own `download` name. */
export const rulesSheetName = (count: number, when: Date = new Date()): string => {
  const day = [
    when.getFullYear(),
    String(when.getMonth() + 1).padStart(2, '0'),
    String(when.getDate()).padStart(2, '0'),
  ].join('-');
  return `charlie-rules-${count}-${day}.xlsx`;
};

/** Read a file against this catalog and this library, without creating
 *  anything. */
/** The same file the Export link downloads, fetched into the page instead.
 *
 *  For where the browser will not take delivery of it: a managed browser can
 *  refuse a download outright ("contact your organization"), and a rule
 *  library nobody can get out of the console is the thing exporting exists to
 *  prevent. This is the same bytes by another road - the page asks for them
 *  as it asks for anything else, and what happens to them next is the
 *  page's business rather than a download manager's.
 */
export async function rulesExportText(ids: number[]): Promise<string> {
  const bundle = await api<unknown>(`/api/rules/export?${ids.map((id) => `ids=${id}`).join('&')}`);
  // Indented as the server indents it, so the two roads deliver the same
  // file: this is read by people and diffed in pull requests.
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

export function previewRuleImport(file: File): Promise<RuleImportPlan> {
  const body = new FormData();
  body.append('file', file);
  return api<RuleImportPlan>('/api/rules/import/preview', { method: 'POST', body });
}

/** Create the rules that were ticked, as drafts. Each is checked again on
 *  the way in: the preview is advice, not permission. */
export const useImportRules = () =>
  useChange(
    (rules: RulePortable[]) => api<RuleImportResult>('/api/rules/import', { method: 'POST', body: { rules } }),
    rulesChanged,
  );

// ---------------------------------------------------------------- helpers
export interface ComponentPath {
  module: Module;
  businessObject: BusinessObject;
  component: Component;
}

/** A component is ready to be loaded once its golden template is in the HDL
 *  Library: the template is where its attributes come from, so until the .dat
 *  file is there is nothing for a workspace to load. The library says so on
 *  the component, and a workspace will not take one that is not ready. */
export const hasTemplate = (component: Component): boolean => component.template !== null;

/** Every component with its module and business object, in catalog order. */
export function flattenCatalog(modules: Module[]): ComponentPath[] {
  return modules.flatMap((module) =>
    module.businessObjects.flatMap((businessObject) =>
      businessObject.components.map((component) => ({ module, businessObject, component })),
    ),
  );
}
