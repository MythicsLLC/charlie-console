/* Phase 1 data: pods, catalog, workspaces, users, rules, overview.
 * Types mirror apps/api/charlie/schemas/core.py (camelCase on the wire). */

import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';

import type { Role } from './auth';
import { api } from './client';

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
  miscSetup: MiscSetup | null;
  /** "2 of 4 action codes set · 1 rule · else → INACTIVE"; "" when not set up. */
  miscSummary: string;
  workspaceCount: number;
  canLoad: boolean;
}

/* The four events a load is about. Which code an instance uses for each of
 * them depends on the kind of assignment - an employee is hired by HIRE and a
 * contingent worker added by ADD_CWK - so the codes are held per assignment
 * type and the types are read off the pod (`useAssignmentTypes`). */
export const ACTION_GROUPS = [
  { key: 'hire', label: 'Hire' },
  { key: 'rehire', label: 'Rehire' },
  { key: 'termination', label: 'Termination' },
  { key: 'globalTransfer', label: 'Global transfer' },
] as const;

export type ActionGroup = (typeof ACTION_GROUPS)[number]['key'];

export interface MiscSetup {
  version: 2;
  /** Keyed by the assignment type the instance reports: `{ E: { hire: [...] } }`. */
  actionCodes: Record<string, Record<ActionGroup, string[]>>;
  /** Set only where the pod's report binds AssignmentType to no lookup and an
   *  administrator said which of its lookups holds the types. */
  assignmentTypeLookup?: string;
  statusMapping: { rules: Array<{ ifActionCodes: string[]; then: string }>; else: string };
  updatedBy?: string;
  updatedAt?: string;
}

/** One value a pod's instance defines, as an author would write it. */
export interface LookupCode {
  value: string;
  meaning: string;
  enabled: boolean;
}

/** What a pod says about its assignment types, for the setup dialog. */
export interface AssignmentTypes {
  /** The lookup the codes came from, by the instance's own name for it. */
  lookup: string;
  /** Whether an administrator named it rather than the pod's report. */
  chosen: boolean;
  types: LookupCode[];
  /** Every lookup the pod holds, for naming it by hand. */
  lookups: string[];
  /** The codes the instance holds for ActionCode, to fill the boxes from. */
  actionCodes: LookupCode[];
}

export interface PodInput {
  name?: string;
  customer: string;
  env: PodEnv;
  baseUrl: string;
  serviceAccount: string;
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

/** The date formats the console reads a customer's workbook with. Empty is
 *  "work it out from the file", which reads each column's own values and
 *  falls back to day first. The rest are read as given: a value in another
 *  shape is handed back as unreadable rather than read a second way round.
 *  Mirrors `transform.DATE_PATTERNS` on the server. */
export const DATE_FORMATS: { id: string; label: string }[] = [
  { id: '', label: 'Work it out from the file' },
  { id: 'DD/MM/YYYY', label: 'DD/MM/YYYY — 31/12/2024' },
  { id: 'MM/DD/YYYY', label: 'MM/DD/YYYY — 12/31/2024' },
  { id: 'YYYY-MM-DD', label: 'YYYY-MM-DD — 2024-12-31' },
  { id: 'DD-MON-YYYY', label: 'DD-MON-YYYY — 31-Dec-2024' },
];

export interface UserRow {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: Role;
  active: boolean;
  ssoLinked: boolean;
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

export interface RuleInput {
  name: string;
  description: string;
  /** Defaults to one component, which was the only level there was. */
  scope?: RuleScope;
  componentId?: number | null;
  businessObjectId?: number | null;
  moduleId?: number | null;
  sql: string;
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
export const usePods = () => useQuery({ queryKey: keys.pods, queryFn: () => api<Pod[]>('/api/pods') });
export const useCatalog = () => useQuery({ queryKey: keys.catalog, queryFn: () => api<Module[]>('/api/catalog') });
export const useWorkspaces = () =>
  useQuery({ queryKey: keys.workspaces, queryFn: () => api<Workspace[]>('/api/workspaces') });
export const useUsers = (enabled = true) =>
  useQuery({ queryKey: keys.users, queryFn: () => api<UserRow[]>('/api/users'), enabled });
export const useRules = () => useQuery({ queryKey: keys.rules, queryFn: () => api<Rule[]>('/api/rules') });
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
/** The assignment types a pod reports, and the action codes it holds.
 *  `lookup` names the lookup to read them from, where the pod's report does
 *  not bind one to AssignmentType. */
export const useAssignmentTypes = (podId: number | null, lookup = '') =>
  useQuery({
    queryKey: ['assignment-types', podId ?? 0, lookup] as const,
    enabled: podId !== null,
    queryFn: () => {
      const search = lookup ? `?lookup=${encodeURIComponent(lookup)}` : '';
      return api<AssignmentTypes>(`/api/pods/${podId}/assignment-types${search}`);
    },
  });

export const useSaveMiscSetup = () =>
  useChange(
    ({ id, setup }: { id: number; setup: MiscSetup }) =>
      api<Pod>(`/api/pods/${id}/misc-setup`, { method: 'PUT', body: setup }),
    [keys.pods],
  );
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
export const useRejectRule = () =>
  useChange(
    ({ id, note }: { id: number; note: string }) =>
      api<Rule>(`/api/rules/${id}/reject`, { method: 'POST', body: { note } }),
    [...rulesChanged, ...ruleAside],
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
