/* How a push reads in a line: its duration and its result. */

import { isLive, type Upload } from '../../api/uploads';

export function duration(seconds: number | null): string {
  if (seconds == null) return '—';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  return `${m} min ${Math.round(seconds - m * 60)} s`;
}

/** "48 loaded · 3 in error", or where it stopped. */
export function resultLine(upload: Upload): string {
  if (upload.status === 'Failed' || upload.status === 'Cancelled') return `Stopped at ${upload.phase}`;
  if (isLive(upload)) return `${upload.phase}…`;
  const c = upload.counts;
  const errors = c.errors ? ` · ${c.errors} in error` : '';
  // An import-only push loaded nothing and was never asked to. "0 loaded"
  // reads as a load that ran and did nothing, which is a different thing
  // from a file sitting in the pod waiting to be loaded.
  if (upload.fileAction === 'IMPORT_ONLY' && !c.loaded) return `${c.imported} imported, not loaded${errors}`;
  return `${c.loaded} loaded${errors}`;
}
