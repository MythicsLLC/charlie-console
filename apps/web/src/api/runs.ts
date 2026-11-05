/* Phase 3 data: validation runs and their findings, rule SQL checks, and the
 * Claude SQL assistant. Types mirror apps/api/charlie/schemas/runs.py. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './client';
import { keys as coreKeys, type ActionGroup } from './core';
import { fileKeys, journeyKeys } from './journey';
import type { Reach } from '../features/rules/reach';

export type RunStatus = 'Passed' | 'Failed';
export type CheckStatus = 'Passed' | 'Failed' | 'Warning' | 'Error' | 'Skipped';

export interface Check {
  name: string;
  status: CheckStatus;
  ruleId: number | null;
  findings: number;
  message: string;
  sql: string;
  columns: string[];
  sample: string[][];
  severity: string;
  includeInDat: boolean;
  /** One rendered reason per row of `sample`; empty when the rule has none. */
  reasons: string[];
  /** How many records this check keeps out of the .dat. */
  excluded: number;
}

export interface RunSummary {
  id: number;
  workspaceId: number;
  workspaceName: string;
  componentId: number;
  componentName: string;
  kind: 'validate' | 'rules';
  status: RunStatus;
  records: number;
  findings: number;
  executedBy: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface Run extends RunSummary {
  results: Check[];
  /** Findings from rules that do not stop the load. */
  warnings: number;
  /** Records the validation keeps out of the .dat. */
  excluded: number;
}

export interface SqlVerdict {
  ok: boolean;
  errors: string[];
  warnings: string[];
  tables: string[];
  /** For a rule past one component: how many are in reach, and which of them
   *  its columns fit. Both empty for a component rule. */
  reach: number;
  fits: string[];
  /** The columns the SQL returns: the only ones a reason can fill in. */
  outputs: string[];
}

/** What a column is, which is how the editor groups them: the template's own
 *  first, then the flexfield slots. `load` is the console's bookkeeping and
 *  `data` a reference table's column. */
export type SchemaColumnKind = 'template' | 'flex' | 'load' | 'data';

export interface SchemaColumn {
  name: string;
  /** The column as a rule has to write it: `"PersonNumber"`, since a column
   *  is named after its attribute and PostgreSQL folds an unquoted name. */
  sqlName: string;
  type: string;
  note: string;
  kind: SchemaColumnKind;
  attribute: string;
  required: boolean;
  key: boolean;
}

export interface SchemaTable {
  name: string;
  /** The table as a rule has to write it: `"PersonName"`. */
  sqlName: string;
  /** The component whose table it is, where it is one: the editor reads the
   *  path out of the catalog it already holds. */
  componentId: number | null;
  description: string;
  reference: boolean;
  columns: SchemaColumn[];
}

export interface RuleSchema {
  componentId: number;
  stagingTable: string;
  /** And as a rule has to write it, quotes and all. */
  stagingTableSql: string;
  /** The tables a rule here may read, the rows being validated first. */
  tables: SchemaTable[];
  /** The component's attributes, as a rule's reason names them. */
  attributes: string[];
  /** One table per component the rule reaches, each under its own name: what
   *  Show tables puts in front of an author. */
  componentTables: SchemaTable[];
  /** Where the flexfield slots were named from, and how many tables the
   *  reach has beyond the ones here. */
  workspaceId: number | null;
  moreTables: number;
}

export type AiModelCategory = 'writing' | 'drafting' | 'review';

/** Which API a model is spoken to through. The server adds one by shipping
 *  code that can talk to it, so this mirrors `llm.PROVIDERS`. */
export type AiProvider = 'anthropic' | 'openai' | 'gemini';

export interface AiModel {
  id: number;
  name: string;
  modelId: string;
  role: string;
  category: AiModelCategory;
  effort: string;
  maxTokens: number;
  /** Passes at a rule before the assistant gives up. */
  attempts: number;
  active: boolean;
  createdBy: string;
  createdAt: string;
  supportsEffort: boolean;
  /** Whether this model's API key is stored. Never the key itself. */
  keySet: boolean;
  /** Which API its requests are shaped for. */
  provider: AiProvider;
  /** Where they go. Empty means the provider's own endpoint. */
  baseUrl: string;
  /** Whatever a gateway needs besides the key. */
  headers: Record<string, string>;
}

/** What the model form sends.
 *
 * `apiKey` is write-only: sent once to be sealed, never read back, and left
 * out entirely to keep the stored one. `headers` is the same bargain for a
 * different reason - the form has no editor for them, so it sends them only
 * when something supplied a new set, and omitting them keeps what is stored. */
export type AiModelInput = Omit<
  AiModel,
  'id' | 'active' | 'supportsEffort' | 'createdBy' | 'createdAt' | 'keySet' | 'headers'
> & {
  apiKey?: string;
  headers?: Record<string, string>;
};

/** What a model answered when it was tried. Nothing is saved. */
export interface AiTry {
  ok: boolean;
  model: string;
  sql: string;
  explanation: string;
  ms: number;
  usage: Record<string, number>;
  error: string;
}

export interface AiStatus {
  configured: boolean;
  apiKeySet: boolean;
  note: string;
  lastError: string;
  activeModel: string;
  requestsPerHour: number;
}

export interface AiDraft {
  sql: string;
  explanation: string;
  model: string;
  rounds: number;
  verification: SqlVerdict;
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const runKeys = {
  all: ['runs'] as const,
  component: (ws: number, c: number) => ['runs', 'component', ws, c] as const,
  run: (id: number) => ['runs', 'one', id] as const,
  schema: (c: number) => ['rule-schema', c] as const,
  aiStatus: ['ai', 'status'] as const,
  aiModels: ['ai', 'models'] as const,
};

const base = (ws: number) => `/api/workspaces/${ws}`;

export const useRuns = () => useQuery({ queryKey: runKeys.all, queryFn: () => api<RunSummary[]>('/api/runs') });

export const useComponentRuns = (ws: number, c: number, enabled = true) =>
  useQuery({
    queryKey: runKeys.component(ws, c),
    queryFn: () => api<RunSummary[]>(`${base(ws)}/components/${c}/runs`),
    enabled,
  });

export const useRunDetail = (id: number | null) =>
  useQuery({
    queryKey: runKeys.run(id ?? 0),
    queryFn: () => api<Run>(`/api/runs/${id}`),
    enabled: id !== null,
  });

/** What a rule at this reach may read. `reach` is the picker's value, and
 *  `workspaceId` - a workspace chosen in Show tables - names the flexfield
 *  slots: which attribute is in `flex1` is that workspace's own answer. */
export const useRuleSchema = (reach: Reach | null, workspaceId: number | null = null) =>
  useQuery({
    queryKey: [
      ...runKeys.schema(reach?.componentId ?? 0),
      reach?.scope,
      reach?.businessObjectId,
      reach?.moduleId,
      workspaceId ?? 0,
    ],
    queryFn: () => {
      const where = workspaceId === null ? '' : `&workspaceId=${workspaceId}`;
      return api<RuleSchema>(`/api/rules/schema?${reachQuery(reach as Reach)}${where}`);
    },
    enabled: reach !== null && reachChosen(reach),
  });

/** A reach the catalog can answer about: the wider two need no id, the
 *  component one is nothing until a component is picked. */
export const reachChosen = (reach: Reach): boolean => reach.scope !== 'component' || reach.componentId !== null;

const reachQuery = (reach: Reach): string => {
  const parts = [`scope=${reach.scope}`];
  if (reach.componentId !== null) parts.push(`componentId=${reach.componentId}`);
  if (reach.businessObjectId !== null) parts.push(`businessObjectId=${reach.businessObjectId}`);
  if (reach.moduleId !== null) parts.push(`moduleId=${reach.moduleId}`);
  return parts.join('&');
};

export const useAiStatus = () =>
  useQuery({ queryKey: runKeys.aiStatus, queryFn: () => api<AiStatus>('/api/ai/status') });

export const useAiModels = () =>
  useQuery({ queryKey: runKeys.aiModels, queryFn: () => api<AiModel[]>('/api/ai/models') });

/** Validate or Run rules: records a run, and refreshes the journey and history. */
export function useRunActions(ws: number) {
  const client = useQueryClient();
  const after = (run: Run) => {
    client.setQueryData(runKeys.run(run.id), run);
    // And what the business object would push: a validation is what makes a
    // component ready for the file, and what makes a file already built
    // from it out of date.
    return Promise.all(
      [journeyKeys.journey(ws), runKeys.all, coreKeys.overview, ...fileKeys(ws)].map((queryKey) =>
        client.invalidateQueries({ queryKey: [...queryKey] }),
      ),
    );
  };
  return {
    validate: useMutation({
      mutationFn: (componentId: number) =>
        api<Run>(`${base(ws)}/components/${componentId}/validate`, { method: 'POST' }),
      onSuccess: after,
    }),
    runRules: useMutation({
      mutationFn: (componentId: number) =>
        api<Run>(`${base(ws)}/components/${componentId}/run-rules`, { method: 'POST' }),
      onSuccess: after,
    }),
  };
}

/** One assignment type in a pod's setup, and what it calls its events. */
export interface AssignmentTypeCodes {
  value: string;
  /** By ACTION_GROUPS; an event the setup says nothing about is left out. */
  groups: Partial<Record<ActionGroup, string[]>>;
}

export interface PodCodes {
  podId: number | null;
  podName: string;
  assignmentTypes: AssignmentTypeCodes[];
  /** What an administrator would have to fix, when there is nothing to offer. */
  note: string;
}

/** The codes a rule written here will actually meet: the miscellaneous setup
 *  of the pod behind the workspace the author is testing against, by
 *  assignment type. Nothing else - a lookup is browsed through `usePodValues`,
 *  and what it holds says nothing about which codes this customer loads. */
export const usePodCodes = (workspaceId: number | null) =>
  useQuery({
    queryKey: ['pod-codes', workspaceId ?? 0] as const,
    enabled: workspaceId !== null,
    // What is on the screen stays there while the next instance's codes are
    // read: a panel that empties itself between two answers is a panel that
    // flickers every time somebody changes their mind.
    placeholderData: (previous) => previous,
    queryFn: () => api<PodCodes>(`/api/rules/pod-codes?workspaceId=${workspaceId}`),
  });

/** One permitted value a pod's instance defines. */
export interface PodValue {
  value: string;
  meaning: string;
  enabled: boolean;
}

export interface PodValues {
  lookups: string[];
  /** The lookup the values came from: what was asked for, or the first the
   *  pod holds where that was nothing. */
  lookup: string;
  values: PodValue[];
}

/** The codes one of a pod's lookups holds, for the chips in the SQL editor.
 *  Without a lookup named, only the list of lookups comes back. */
export const usePodValues = (podId: number | null, lookup: string, q: string) =>
  useQuery({
    queryKey: ['pod-values', podId ?? 0, lookup, q],
    enabled: podId !== null,
    // The lookups it holds come back with every answer, so without this the
    // list of them empties while the codes of one are being read - and the
    // chips blank on every keystroke of the search.
    placeholderData: (previous) => previous,
    queryFn: () => {
      const search = new URLSearchParams({ podId: String(podId) });
      if (lookup) search.set('lookup', lookup);
      if (q) search.set('q', q);
      return api<PodValues>(`/api/rules/pod-values?${search}`);
    },
  });

export const verifySql = (reach: Reach, sql: string) =>
  api<SqlVerdict>('/api/rules/verify', { method: 'POST', body: { ...reach, sql } });

/** The query laid out, by the parser that checks it: keywords up, a clause
 *  to a line, the wildcard carried through. SQL it cannot read comes back as
 *  an error and the box is left alone. */
export const formatSql = (sql: string) => api<{ sql: string }>('/api/rules/format', { method: 'POST', body: { sql } });

/** What SQL did to a workspace's rows: what it read and what it flagged. */
export interface SqlTrial {
  ok: boolean;
  errors: string[];
  warnings: string[];
  tables: string[];
  workspaceName: string;
  component: string;
  transformed: number;
  records: number;
  flagged: number;
  columns: string[];
  sample: string[][];
  capped: boolean;
}

/** SQL that is not a rule yet, run against a workspace's own rows, so it can
 *  be written against the records it is meant to catch rather than saved
 *  first and corrected after. */
export const trialSql = (reach: Reach, sql: string, workspaceId: number, componentId: number | null) =>
  api<SqlTrial>('/api/rules/trial', {
    method: 'POST',
    body: { ...reach, sql, workspaceId, componentId: componentId ?? reach.componentId },
  });

export const writeSql = (componentId: number, request: string) =>
  api<AiDraft>('/api/ai/sql', { method: 'POST', body: { componentId, request } });

/** One pass at the model, as the NLP tab shows it. */
export interface NlpRound {
  attempt: number;
  model: string;
  sql: string;
  explanation: string;
  ok: boolean;
  errors: string[];
  /** How many test rows it flagged once it ran; null if it never ran. */
  findings: number | null;
}

export interface NlpDraft {
  ok: boolean;
  sql: string;
  explanation: string;
  model: string;
  rounds: NlpRound[];
  verification: SqlVerdict;
  testRows: number;
}

/** Plain English in, a rule that has been run against test rows out. Each
 * answer is verified and executed; whatever went wrong goes back to the same
 * model and it tries again, for `rounds` passes. */
/** How many passes the model gets is its own setting (`AiModel.attempts`),
 *  so the request does not carry one. */
export const writeRule = (componentId: number, request: string) =>
  api<NlpDraft>('/api/ai/rule', { method: 'POST', body: { componentId, request } });

/** Effort and Use this: the two the table changes in place. Kept separate
 * from the library actions below so the row's own controls stay a one-liner. */
export function useAiModelActions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: number; effort?: string; active?: true }) =>
      api<AiModel[]>(`/api/ai/models/${id}`, { method: 'PATCH', body }),
    onSuccess: (models) => {
      client.setQueryData(runKeys.aiModels, models);
      return client.invalidateQueries({ queryKey: [...runKeys.aiStatus] });
    },
  });
}

/** Add, edit, try and delete, as the Report Library does it. */
export function useAiLibrary() {
  const client = useQueryClient();
  const refresh = () =>
    Promise.all(
      [runKeys.aiModels, runKeys.aiStatus].map((queryKey) => client.invalidateQueries({ queryKey: [...queryKey] })),
    );
  return {
    save: useMutation({
      mutationFn: ({ id, ...body }: AiModelInput & { id?: number }) =>
        id
          ? api<AiModel[]>(`/api/ai/models/${id}`, { method: 'PATCH', body })
          : api<AiModel[]>('/api/ai/models', { method: 'POST', body }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api<void>(`/api/ai/models/${id}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
    tryOn: useMutation({
      mutationFn: (id: number) => api<AiTry>(`/api/ai/models/${id}/try`, { method: 'POST' }),
      // A try saves nothing, but it does clear or set the status panel's
      // "last problem", so the status is re-read.
      onSuccess: refresh,
    }),
  };
}
