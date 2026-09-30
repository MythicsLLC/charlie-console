/* The Report Library and pods' reference data (Phase 4.4). Types mirror
 * apps/api/charlie/schemas/reports.py. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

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

export type ReportInput = Omit<Report, 'id' | 'createdBy' | 'createdAt' | 'columns' | 'columnsAt' | 'tableName'> & {
  /** Left empty, the table is named after the report (`rpt_lookup_values`). */
  tableName: string | null;
};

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

export const useReports = () => useQuery({ queryKey: keys.reports, queryFn: () => api<Report[]>('/api/reports') });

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
      mutationFn: ({ id, podId }: { id: number; podId: number }) =>
        api<Preview>(`/api/reports/${id}/try`, { method: 'POST', body: { podId } }),
      // A try stores no rows, but it does record the shape the pod returned.
      onSuccess: refresh,
    }),
  };
}

export function useLoadReference(pod: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (reportId: number) => api<Reference>(`/api/pods/${pod}/reference/${reportId}`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...keys.reference(pod)] }),
  });
}
