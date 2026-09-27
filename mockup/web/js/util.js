// Small helpers shared by every page.

/** Escape text destined for HTML. Every value from the API goes through this. */
export function esc(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "2 hrs ago" from an ISO timestamp. */
export function relTime(iso) {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + " min ago";
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return hrs + (hrs === 1 ? " hr ago" : " hrs ago");
  const days = Math.round(hrs / 24);
  if (days < 30) return days + (days === 1 ? " day ago" : " days ago");
  return new Date(iso).toISOString().slice(0, 10);
}

export function plural(count, one, many) {
  return count + " " + (count === 1 ? one : (many || one + "s"));
}

/** Count what an HDL structure actually contains. */
export function countStructure(structure) {
  let bos = 0;
  let components = 0;
  for (const module of Object.keys(structure || {})) {
    for (const bo of Object.keys(structure[module])) {
      bos += 1;
      components += structure[module][bo].length;
    }
  }
  return { modules: Object.keys(structure || {}).length, bos, components };
}

export function byId(id) {
  return document.getElementById(id);
}

export function value(id, fallback = "") {
  const el = byId(id);
  return el ? el.value : fallback;
}

/** A real native file picker. The <input> is created off-DOM so a modal
 *  repaint never loses it, and it's never added to the page. */
export function pickFile(accept, onPicked) {
  const input = document.createElement("input");
  input.type = "file";
  if (accept) input.accept = accept;
  input.onchange = () => {
    const file = input.files && input.files[0];
    if (file) onPicked(file);
  };
  input.click();
}

/** Same as pickFile, but lets the OS dialog select several files at once
 *  (ctrl/shift-click, or drag-select). Always calls back with an array,
 *  even for a single file. */
export function pickFiles(accept, onPicked) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  if (accept) input.accept = accept;
  input.onchange = () => {
    const files = input.files ? Array.from(input.files) : [];
    if (files.length) onPicked(files);
  };
  input.click();
}
