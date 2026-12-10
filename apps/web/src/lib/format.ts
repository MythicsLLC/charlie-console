/* Wording helpers shared by pages (from the mockup's util.js). */

export function plural(count: number, one: string, many?: string): string {
  // Grouped, because a reference table runs to six figures and "126123 rows"
  // has to be counted rather than read. Interpolated when it is not a number
  // to format: this is a wording helper on a page, and a field a response
  // left out should not take the page down with it.
  const shown = Number.isFinite(count) ? count.toLocaleString() : `${count}`;
  return `${shown} ${count === 1 ? one : (many ?? `${one}s`)}`;
}

/** "just now", "5 min ago", "2 hrs ago", "3 days ago", then the date. */
export function relTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const mins = Math.round((now - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return new Date(iso).toISOString().slice(0, 10);
}

/** "4.2 MB", "860 KB" - the size of a file being handed over or fetched.
 *  Never "0 KB": a file the server kept has bytes in it, and a rounded zero
 *  reads as an empty one. */
export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The message to show for a failed request. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

/** "21 Sep 2026, 10:42:07" in the viewer's local time. */
export function formatStamp(iso: string): string {
  const d = new Date(iso);
  return (
    `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/** How long something took, for a progress readout: "48s", "6m 12s", "1h 04m".
 * Zero-padded past a minute so the number stops jumping width while it ticks. */
export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
