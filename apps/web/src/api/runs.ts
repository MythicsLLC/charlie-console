/* Phase 3 data: validation runs and their findings, rule SQL checks, and the
 * Claude SQL assistant. Types mirror apps/api/charlie/schemas/runs.py. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, ApiError } from './client';
import { keys as coreKeys, type BindValues, type RuleBind } from './core';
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
  /** Whether the chosen workspace's pod holds this reference table's data.
   *  Three states: null is "no workspace chosen, so nobody asked", which has
   *  to read differently from false. A run skips a rule reading an unloaded
   *  reference table whole, so false is worth saying loudly and null is not
   *  worth saying at all. */
  loaded: boolean | null;
  loadedAt: string | null;
  rowCount: number;
  /** The report that fills it, so "not loaded" can name what to go and load.
   *  Empty for the lookup table a run builds from every lookup report. */
  report: string;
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
  /** The pod that workspace loads into. The permitted values a lookup rule
   *  checks against are the pod's, not the workspace's, so choosing a
   *  workspace is choosing which instance the rule is written about - and
   *  the editor says which one rather than leaving it implied. */
  podId: number | null;
  podName: string;
  moreTables: number;
  /** These same tables written as a brief for an assistant this console is
   *  not talking to: what a validation rule has to be, and the schema as
   *  DDL. The editor's Copy prompt button hands it over unchanged, so an
   *  author writing rules in their own ChatGPT window is told what the
   *  built-in assistant is told. */
  prompt: string;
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
  /** The rule editor's NLP tab: describe the rule, and the active model
   *  writes it. Off until an administrator turns it on, because every
   *  attempt spends the key that model carries. */
  nlpEnabled: boolean;
  /** The rule editor's Copy prompt button: the brief for whichever
   *  assistant the author already has open. Spends nothing of this
   *  server's, and is a separate answer for that reason. */
  promptEnabled: boolean;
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

/** What the rule editor may offer an author, set on the AI assistant page.
 *  One switch at a time: the body names the one that was thrown, and the
 *  other is left exactly as it was. The whole status comes back, so the page
 *  that sets these is the page that holds the answer. */
export function useAiSwitches() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { nlpEnabled?: boolean; promptEnabled?: boolean }) =>
      api<AiStatus>('/api/ai/switches', { method: 'PATCH', body }),
    onSuccess: (status) => client.setQueryData(runKeys.aiStatus, status),
  });
}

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

/* Both of these are sent the bind variables the editor holds. A brace is not
 * SQL: the checker reads the query with each one filled in, and the formatter
 * stands something parseable in for it and puts the brace back, so the rule is
 * stored as it was written. */
export const verifySql = (reach: Reach, sql: string, binds: RuleBind[] = []) =>
  api<SqlVerdict>('/api/rules/verify', { method: 'POST', body: { ...reach, sql, binds } });

/** The query laid out, by the parser that checks it: keywords up, a clause
 *  to a line, the wildcard and the bind variables carried through. SQL it
 *  cannot read comes back as an error and the box is left alone. */
export const formatSql = (sql: string, binds: RuleBind[] = []) =>
  api<{ sql: string }>('/api/rules/format', { method: 'POST', body: { sql, binds } });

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
export const trialSql = (
  reach: Reach,
  sql: string,
  workspaceId: number,
  componentId: number | null,
  /** The variables as the editor declared them: there is no rule yet to read
   *  them off, so the trial is sent the declarations. */
  declared: RuleBind[] = [],
  /** And what to use for them this once, where the trial is being run with
   *  another customer's words. */
  binds: BindValues = {},
) =>
  api<SqlTrial>('/api/rules/trial', {
    method: 'POST',
    body: {
      ...reach,
      sql,
      workspaceId,
      componentId: componentId ?? reach.componentId,
      declared,
      binds,
    },
  });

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
      // A failed try comes back as a failed request (so the network tab and
      // the console show it), carrying the answer the dialog draws: that is
      // returned, not thrown, and the dialog shows the reason against it.
      mutationFn: (id: number) =>
        api<AiTry>(`/api/ai/models/${id}/try`, { method: 'POST' }).catch((err: unknown) => {
          if (!(err instanceof ApiError)) throw err;
          const body = err.body as Partial<AiTry> | undefined;
          if (body?.ok !== false) throw err;
          return { ...body, error: body.error || err.message } as AiTry;
        }),
      // A try saves nothing, but it does clear or set the status panel's
      // "last problem", so the status is re-read.
      onSuccess: refresh,
    }),
  };
}
