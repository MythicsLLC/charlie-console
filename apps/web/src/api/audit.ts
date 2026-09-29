/* The customer dashboard and the audit trail (Phase 5). Types mirror
 * apps/api/charlie/schemas/audit.py. */

import { useQuery } from '@tanstack/react-query';

import { api, withBase } from './client';
import type { PodEnv } from './core';
import type { Upload, UploadStatus } from './uploads';

export interface DashboardPod {
  id: number;
  name: string;
  customer: string;
  env: PodEnv;
  pushes: number;
  succeeded: number;
  withErrors: number;
  failed: number;
  running: number;
  lastPushAt: string | null;
}

export interface AuditEvent {
  id: number;
  at: string;
  actorName: string;
  action: string;
  entity: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string;
}

export const useDashboard = () =>
  useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<{ pods: DashboardPod[]; uploads: Upload[] }>('/api/dashboard'),
    refetchInterval: 10_000,
  });

export const useAllUploads = () =>
  useQuery({ queryKey: ['uploads-all'], queryFn: () => api<Upload[]>('/api/uploads'), refetchInterval: 10_000 });

export interface EventFilter {
  entity: string;
  actor: string;
}

const query = (params: Record<string, string>) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  return q.toString() ? `?${q}` : '';
};

export const useAuditEvents = (filter: EventFilter, enabled: boolean) =>
  useQuery({
    queryKey: ['audit-events', filter],
    queryFn: () => api<AuditEvent[]>(`/api/audit/events${query({ ...filter })}`),
    enabled,
  });

/** Links, not fetches: the browser downloads the CSV with the session cookie. */
export const uploadsCsvUrl = (status: UploadStatus | null, podId: number | null) =>
  withBase(`/api/audit/uploads.csv${query({ status: status ?? '', podId: podId === null ? '' : String(podId) })}`);

export const eventsCsvUrl = (filter: EventFilter) => withBase(`/api/audit/events.csv${query({ ...filter })}`);
