/* The Report Library and pods' reference data (Phase 4.4). Types mirror
 * apps/api/charlie/schemas/reports.py. */

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './client';

export type ReportCategory = 'lookup' | 'mandatory' | 'validation';
export type ReportAttributeFormat = 'xlsx' | 'csv';

/** A column of the table a report fills, as its last run returned it. */
export interface ReportColumn {
  name: string;
  type: string;
  /** The header the report returned it under, when that differs. */
  source: string;
}

export interface Report {
  id: number;
  name: string;
  catalogPath: string;
  category: ReportCategory;
  /** The HDL Library module it belongs to; null when it says which. */
  moduleId: number | null;
  /** Sent with the id, so the library can show it without the catalog. */
  moduleName: string;
  attributeFormat: ReportAttributeFormat;
  /** The table it fills, and the name rules read it by. */
  tableName: string;
  /** The columns its last run returned; empty until it has run once. */
  columns: ReportColumn[];
  columnsAt: string | null;
  params: Record<string, string>;
  createdBy: string;
  createdAt: string;
}

/** What is written about a report. The table it fills is not among them:
 *  the server names it after the report (`rpt_lookup_values`) and keeps it,
 *  so nothing here can set it or has to carry it. */
export type ReportInput = Omit<
  Report,
  'id' | 'createdBy' | 'createdAt' | 'columns' | 'columnsAt' | 'tableName' | 'moduleName'
>;

export interface Target {
  name: string;
  description: string;
  columns: Array<{ name: string; type: string }>;
}

export interface Reference {
  table: string;
  reportId: number | null;
  reportName: string;
  rows: number;
  loadedBy: string;
  loadedAt: string;
  /** The batch this came from. Tables sharing a batchAt were loaded together
   * and are in step; null for rows an older build loaded one at a time. */
  batchAt: string | null;
  loadId: number | null;
}

export type LoadStatus = 'Queued' | 'In progress' | 'Succeeded' | 'Completed with errors' | 'Failed' | 'Cancelled';
export type ItemStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';

export interface LoadItem {
  id: number;
  reportId: number;
  reportName: string;
  category: string;
  tableName: string;
  status: ItemStatus;
  rows: number;
  error: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A batch of report runs. Reports take ten to fifteen minutes, so they run
 * in the worker (ADR 0008) and this is what the page watches. */
export interface Load {
  id: number;
  podId: number;
  kind: 'load' | 'try';
  status: LoadStatus;
  error: string;
  startedBy: string;
  startedAt: string;
  finishedAt: string | null;
  /** Reports finished out of reports asked for: the only honest progress
   * there is, because BI Publisher reports none while a report runs. */
  done: number;
  total: number;
  rows: number;
  finished: boolean;
  items: LoadItem[];
  preview: Preview | null;
}

export interface Preview {
  table: string;
  columns: ReportColumn[];
  rows: string[][];
  total: number;
}

export interface CatalogItem {
  name: string;
  path: string;
  kind: 'folder' | 'report';
}

/** One folder of a pod's BI Publisher catalog (administrators). */
export const useCatalog = (podId: number | null, path: string) =>
  useQuery({
    queryKey: ['bip-catalog', podId, path],
    queryFn: () => api<CatalogItem[]>(`/api/reports/catalog?podId=${podId}&path=${encodeURIComponent(path)}`),
    enabled: podId !== null,
    retry: false,
  });

const keys = {
  reports: ['reports'] as const,
  targets: ['report-targets'] as const,
  reference: (pod: number) => ['pod-reference', pod] as const,
};

export const useReports = (enabled = true) =>
  useQuery({ queryKey: keys.reports, queryFn: () => api<Report[]>('/api/reports'), enabled });

export const useTargets = () =>
  useQuery({ queryKey: keys.targets, queryFn: () => api<Target[]>('/api/reports/targets'), staleTime: Infinity });

export const usePodReference = (pod: number) =>
  useQuery({ queryKey: keys.reference(pod), queryFn: () => api<Reference[]>(`/api/pods/${pod}/reference`) });

export function useReportActions() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: [...keys.reports] });
  return {
    save: useMutation({
      mutationFn: ({ id, ...body }: ReportInput & { id?: number }) =>
        id
          ? api<Report>(`/api/reports/${id}`, { method: 'PATCH', body })
          : api<Report>('/api/reports', { method: 'POST', body }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api<void>(`/api/reports/${id}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
    tryOn: useMutation({
      // A try runs the report, so it goes through the worker like any other
      // and answers with the batch to watch.
      mutationFn: ({ id, podId }: { id: number; podId: number }) =>
        api<Load>(`/api/reports/${id}/try`, { method: 'POST', body: { podId } }),
      onSuccess: refresh,
    }),
  };
}

// ------------------------------------------------- batches, and watching them
const loadKey = (pod: number, id: number | null) => ['reference-load', pod, id] as const;

/** How long to wait before asking again, by how long the batch has been
 * running. A report takes ten to fifteen minutes, so polling every second
 * for all of it would be nine hundred requests to watch one bar: quick at
 * first, where something is about to change, then settling down. */
export function pollAfter(elapsedMs: number): number {
  if (elapsedMs < 15_000) return 1_000;
  if (elapsedMs < 60_000) return 3_000;
  return 5_000;
}

/** Watches one batch until it finishes. Polling stops the moment it does. */
export function useLoad(pod: number, id: number | null) {
  return useQuery({
    queryKey: loadKey(pod, id),
    queryFn: () => api<Load>(`/api/pods/${pod}/reference/loads/${id}`),
    enabled: id !== null,
    refetchInterval: (query) => {
      const load = query.state.data;
      if (!load || load.finished) return false;
      return pollAfter(Date.now() - new Date(load.startedAt).getTime());
    },
  });
}

/** The same question for every batch the island is following, on the same
 *  key `useLoad` uses: a batch watched from the shell and the same batch
 *  open on its pod's page are one request, not two. */
export const useTrackedLoads = (refs: Array<{ podId: number; id: number }>) =>
  useQueries({
    queries: refs.map(({ podId, id }) => ({
      queryKey: loadKey(podId, id),
      queryFn: () => api<Load>(`/api/pods/${podId}/reference/loads/${id}`),
      refetchInterval: (query: { state: { data: Load | undefined } }) => {
        const load = query.state.data;
        if (!load || load.finished) return false as const;
        return pollAfter(Date.now() - new Date(load.startedAt).getTime());
      },
    })),
  });

/** The batch the pod is showing: the one running, or the last one. Asked for
 * once on load, so a page opened mid-batch picks the running one back up. */
export function useLatestLoad(pod: number) {
  return useQuery({
    queryKey: ['reference-load-latest', pod] as const,
    queryFn: () => api<Load | null>(`/api/pods/${pod}/reference/loads/latest`),
  });
}

export function useLoadActions(pod: number) {
  const client = useQueryClient();
  /* A finished batch has changed the pod's reference data and the reports'
   * recorded shapes, so both are re-read. */
  const settled = async (load: Load) => {
    await client.setQueryData(loadKey(pod, load.id), load);
    if (load.finished) {
      await Promise.all([
        client.invalidateQueries({ queryKey: [...keys.reference(pod)] }),
        client.invalidateQueries({ queryKey: [...keys.reports] }),
      ]);
    }
    await client.invalidateQueries({ queryKey: ['reference-load-latest', pod] });
  };
  return {
    /** With no reportIds, every lookup and mandatory-fields report: they are
     * asked for together so the tables they fill are one load. */
    start: useMutation({
      mutationFn: (reportIds?: number[]) =>
        api<Load>(`/api/pods/${pod}/reference/loads`, {
          method: 'POST',
          body: reportIds ? { reportIds } : {},
        }),
      onSuccess: settled,
    }),
    retry: useMutation({
      mutationFn: (id: number) => api<Load>(`/api/pods/${pod}/reference/loads/${id}/retry`, { method: 'POST' }),
      onSuccess: settled,
    }),
    cancel: useMutation({
      mutationFn: (id: number) => api<Load>(`/api/pods/${pod}/reference/loads/${id}/cancel`, { method: 'POST' }),
      onSuccess: settled,
    }),
    /* Throws away what this pod holds from one report. The library keeps the
     * report and other pods keep their rows: only this pod's copy goes. */
    clear: useMutation({
      mutationFn: (reportId: number) => api<void>(`/api/pods/${pod}/reference/${reportId}`, { method: 'DELETE' }),
      onSuccess: () => client.invalidateQueries({ queryKey: [...keys.reference(pod)] }),
    }),
  };
}
