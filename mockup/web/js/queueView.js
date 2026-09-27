// Pure helpers for showing the cloud upload queue: timestamps, ordering, and
// which entry is the newest. No DOM, so they can be unit tested.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

/** 21 Sep 2026, 10:42:07 in the viewer's local time. */
export function formatStamp(ms) {
  const d = new Date(ms);
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Rows are { id, addedAt, seq }. `seq` breaks ties when two land in the same
// millisecond, so "newest" is never ambiguous.
const newestFirst = (a, b) => b.addedAt - a.addedAt || b.seq - a.seq;

export function sortRows(rows, dir = "desc") {
  const sorted = rows.slice().sort(newestFirst);
  return dir === "asc" ? sorted.reverse() : sorted;
}

export function latestRowId(rows) {
  return rows.length ? rows.slice().sort(newestFirst)[0].id : null;
}
