/* Pushing a business object's .dat to its pod (Phase 4.3), and the calls made
 * to pods (the Logs page). Types mirror apps/api/charlie/schemas/uploads.py. */

import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, withBase } from './client';

export type UploadStatus = 'Queued' | 'In progress' | 'Succeeded' | 'Completed with errors' | 'Failed' | 'Cancelled';

/** What Oracle was asked to do with the file, in HDL's own spelling.
 *  `IMPORT_ONLY` stops at the pod's staging tables: Oracle says what it makes
 *  of every line and nothing reaches anybody's records, so it can be read and
 *  then either loaded (`useUploadActions().load`) or left. */
export type FileAction = 'IMPORT_AND_LOAD' | 'IMPORT_ONLY';
export type StepState = 'done' | 'running' | 'waiting' | 'failed' | 'skipped';

export interface UploadStep {
  key: 'build' | 'ucm' | 'submit' | 'import' | 'load' | 'report';
  label: string;
  state: StepState;
  finishedAt: string | null;
  detail: string;
}

/** One of the three files a load keeps. The customer's records are taken out
 *  of the database when the load finishes, so these are what is left of it. */
export interface ArchivePart {
  kind: 'source' | 'dat' | 'report';
  label: string;
  fileName: string;
  size: number;
  sha256: string;
  detail: string;
  available: boolean;
}

export interface Archive {
  parts: ArchivePart[];
  /** When the workspace's copy of the customer's records was cleared. */
  wipedAt: string | null;
  wipedRows: number;
}

export interface Upload {
  id: number;
  workspaceId: number;
  workspaceName: string;
  businessObjectId: number;
  businessObject: string;
  /** The business object's module, e.g. "Core HR". */
  module: string;
  podId: number;
  podName: string;
  fileName: string;
  status: UploadStatus;
  phase: string;
  fileAction: FileAction;
  /** An import-only data set the pod will still load: what puts the Load
   *  button under the push. False once the load has been asked for, and for a
   *  file Oracle imported no line of. */
  canLoad: boolean;
  steps: UploadStep[];
  counts: { records: number; imported: number; loaded: number; errors: number };
  contentId: string;
  requestId: string;
  error: string;
  startedBy: string;
  startedAt: string;
  finishedAt: string | null;
  durationSeconds: number | null;
  canCancel: boolean;
  /** null for a push queued before loads kept their files. */
  archive: Archive | null;
}

/** One thing Oracle had to say about one line of the file. The same messages
 *  the error report workbook is built from, kept so they can be read here. */
export interface LoadMessage {
  id: number;
  line: number;
  datFile: string;
  businessObject: string;
  process: string;
  userKey: string;
  sourceSystemOwner: string;
  sourceSystemId: string;
  /** Oracle's own MessageTypeCode, e.g. ERROR, WARNING, INFORMATION. */
  kind: string;
  severity: 'error' | 'warning' | 'info';
  text: string;
  details: string;
}

export interface LoadMessages {
  items: LoadMessage[];
  /** Of the whole load, not of this page. */
  total: number;
  errors: number;
  warnings: number;
  offset: number;
  /** Oracle had more than the load was willing to fetch. */
  truncated: boolean;
}

export interface ApiCall {
  id: number;
  uploadId: number;
  method: string;
  path: string;
  status: number | null;
  summary: string;
  /** How big the pod's answer was. The answer itself is asked for a row at a
   *  time (`useLogResponse`): a thousand rows of it is not a page. */
  responseBytes: number;
  contentType: string;
  hasResponse: boolean;
  latencyMs: number;
  at: string;
  fileName: string;
  podName: string;
  businessObject: string;
  workspaceName: string;
}

/** Still moving: the dialog keeps asking while this is true. */
export const isLive = (u: Upload | undefined): boolean => !!u && (u.status === 'Queued' || u.status === 'In progress');

export const POLL_MS = 2000;

/** Download one of a load's archived files. A link, not fetch, so the browser
 *  sends the session cookie and names the file as the server does. */
export const archiveUrl = (uploadId: number, kind: ArchivePart['kind']): string =>
  withBase(`/api/uploads/${uploadId}/archive/${kind}`);

/** A page of Oracle's messages, matching the server's own page size. */
export const MESSAGE_PAGE = 100;

export const uploadKeys = {
  list: (ws: number, bo: number) => ['uploads', ws, bo] as const,
  one: (id: number) => ['upload', id] as const,
  messages: (id: number, errorsOnly: boolean, offset: number) => ['upload-messages', id, errorsOnly, offset] as const,
  gate: (ws: number, bo: number) => ['upload-gate', ws, bo] as const,
  /** Every business object's gate in one workspace, for sending them all
   *  back at once: a write rarely knows which business object it reached. */
  gates: (ws: number) => ['upload-gate', ws] as const,
  logs: (errorsOnly: boolean, uploadId: number | null) => ['logs', errorsOnly, uploadId] as const,
  logResponse: (callId: number) => ['log-response', callId] as const,
};

export const useUploads = (ws: number, bo: number) =>
  useQuery({
    queryKey: uploadKeys.list(ws, bo),
    queryFn: () => api<Upload[]>(`/api/uploads?workspaceId=${ws}&businessObjectId=${bo}`),
  });

/** One upload, asked for every two seconds while it is live. */
export const useUpload = (id: number | null) =>
  useQuery({
    queryKey: uploadKeys.one(id ?? 0),
    queryFn: () => api<Upload>(`/api/uploads/${id}`),
    enabled: id !== null,
    refetchInterval: (query) => (isLive(query.state.data) ? POLL_MS : false),
  });

/** The same question for every push the island is following (`app/island.ts`).
 *
 *  One query key per upload, and the same key `useUpload` uses: a push being
 *  watched from the shell and the same push open on its business object's
 *  screen are one request between them, and one answer, so the panel and the
 *  island can never disagree about what Oracle last said. */
export const useTrackedUploads = (ids: number[]) =>
  useQueries({
    queries: ids.map((id) => ({
      queryKey: uploadKeys.one(id),
      queryFn: () => api<Upload>(`/api/uploads/${id}`),
      refetchInterval: (query: { state: { data: Upload | undefined } }) => (isLive(query.state.data) ? POLL_MS : false),
    })),
  });

/** What Oracle said about a finished load, a page at a time. Asked for only
 *  once the push is over: the messages are read in its last step, so there is
 *  nothing to show before that. The previous page is kept while the next one
 *  loads, so paging does not blink. */
export const useLoadMessages = (id: number | null, errorsOnly: boolean, offset: number, enabled: boolean) =>
  useQuery({
    queryKey: uploadKeys.messages(id ?? 0, errorsOnly, offset),
    queryFn: () =>
      api<LoadMessages>(`/api/uploads/${id}/messages?errorsOnly=${errorsOnly}&offset=${offset}&limit=${MESSAGE_PAGE}`),
    enabled: id !== null && enabled,
    placeholderData: keepPreviousData,
  });

/** Why Start upload would be refused right now (null: it would start). */
export const usePushGate = (ws: number, bo: number, enabled: boolean) =>
  useQuery({
    queryKey: uploadKeys.gate(ws, bo),
    queryFn: () => api<{ blockedReason: string | null }>(`/api/uploads/gate?workspaceId=${ws}&businessObjectId=${bo}`),
    enabled,
  });

export function useUploadActions(ws: number, bo: number) {
  const client = useQueryClient();
  const refresh = () =>
    Promise.all(
      [uploadKeys.list(ws, bo), uploadKeys.gate(ws, bo), ['logs']].map((queryKey) =>
        client.invalidateQueries({ queryKey: [...queryKey] }),
      ),
    );
  return {
    start: useMutation({
      mutationFn: (fileAction: FileAction) =>
        api<Upload>('/api/uploads', {
          method: 'POST',
          body: { workspaceId: ws, businessObjectId: bo, fileAction },
        }),
      onSuccess: (upload) => {
        client.setQueryData(uploadKeys.one(upload.id), upload);
        return refresh();
      },
    }),
    /* Load a data set the pod imported and did not load. Nothing is sent
       again: the pod has the file, and the load goes on the same push. */
    load: useMutation({
      mutationFn: (id: number) => api<Upload>(`/api/uploads/${id}/load`, { method: 'POST' }),
      onSuccess: (upload) => {
        client.setQueryData(uploadKeys.one(upload.id), upload);
        return refresh();
      },
    }),
    cancel: useMutation({
      mutationFn: (id: number) => api<Upload>(`/api/uploads/${id}/cancel`, { method: 'POST' }),
      onSuccess: (upload) => {
        client.setQueryData(uploadKeys.one(upload.id), upload);
        return refresh();
      },
    }),
  };
}

/** Calls made to pods, newest first; refreshed every few seconds so a push
 *  in flight shows up as it happens. */
export const useLogs = (errorsOnly: boolean, uploadId: number | null) =>
  useQuery({
    queryKey: uploadKeys.logs(errorsOnly, uploadId),
    refetchInterval: 5000,
    queryFn: () => {
      const params = new URLSearchParams();
      if (errorsOnly) params.set('errorsOnly', 'true');
      if (uploadId !== null) params.set('uploadId', String(uploadId));
      const query = params.toString();
      return api<ApiCall[]>(`/api/logs${query ? `?${query}` : ''}`);
    },
  });

export interface ApiCallBody {
  id: number;
  text: string;
  size: number;
  contentType: string;
  /** Longer than the server keeps: `text` is its first characters. */
  cut: boolean;
  /** It was kept, and went when the load's records did. */
  wiped: boolean;
}

/** What one call's answer was, asked for when a row is opened and then held:
 *  a call that has finished never answers differently. */
export const useLogResponse = (callId: number | null) =>
  useQuery({
    queryKey: uploadKeys.logResponse(callId ?? 0),
    queryFn: () => api<ApiCallBody>(`/api/logs/${callId}/response`),
    enabled: callId !== null,
    staleTime: Infinity,
  });
