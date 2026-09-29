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
  return `${c.loaded} loaded${c.errors ? ` · ${c.errors} in error` : ''}`;
}
