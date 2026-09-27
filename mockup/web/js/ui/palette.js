// The dark theme's jump-anywhere search (Ctrl/⌘+K): type to filter pages,
// workspaces and components, arrow keys to move, Enter to go. Items are
// { kind, label, hint, run }; the router builds them fresh on every open.

import { esc } from "../util.js";

let overlay = null;
let items = [];
let shown = [];
let active = 0;

const LIMIT = 40;

function matches(item, words) {
  const text = `${item.label} ${item.hint} ${item.kind}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

function paint() {
  const input = overlay.querySelector("input");
  const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  shown = (words.length ? items.filter((i) => matches(i, words)) : items.filter((i) => i.kind !== "Component"))
    .slice(0, LIMIT);
  active = Math.min(active, Math.max(shown.length - 1, 0));
  const list = overlay.querySelector(".palette-list");
  list.innerHTML = shown.length
    ? shown.map((item, i) => `<li role="option" id="pal-${i}" data-i="${i}" class="palette-item${i === active ? " is-active" : ""}"
          aria-selected="${i === active}">
        <span class="palette-kind">${esc(item.kind)}</span>
        <span class="palette-label">${esc(item.label)}</span>
        <span class="palette-hint">${esc(item.hint)}</span>
      </li>`).join("")
    : `<li class="palette-empty">Nothing matches. Try a component, business object or workspace name.</li>`;
  input.setAttribute("aria-activedescendant", shown.length ? `pal-${active}` : "");
  const el = list.querySelector(".is-active");
  if (el) el.scrollIntoView({ block: "nearest" });
}

function choose(i) {
  const item = shown[i];
  if (!item) return;
  closePalette();
  item.run();
}

export function closePalette() {
  if (overlay) overlay.remove();
  overlay = null;
}

export function openPalette(list) {
  closePalette();
  items = list;
  active = 0;
  overlay = document.createElement("div");
  overlay.className = "palette-overlay";
  overlay.innerHTML = `<div class="palette" role="dialog" aria-label="Search">
    <input type="search" placeholder="Search pages, workspaces and components" aria-label="Search"
      role="combobox" aria-expanded="true" aria-controls="paletteList" autocomplete="off">
    <ul class="palette-list" id="paletteList" role="listbox"></ul>
    <div class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
  </div>`;
  document.body.appendChild(overlay);
  const input = overlay.querySelector("input");
  input.addEventListener("input", () => { active = 0; paint(); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { active = Math.min(active + 1, shown.length - 1); paint(); event.preventDefault(); }
    else if (event.key === "ArrowUp") { active = Math.max(active - 1, 0); paint(); event.preventDefault(); }
    else if (event.key === "Enter") { choose(active); event.preventDefault(); }
    else if (event.key === "Escape") { closePalette(); event.preventDefault(); }
  });
  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) closePalette();
  });
  overlay.addEventListener("click", (event) => {
    const li = event.target.closest(".palette-item");
    if (li) choose(Number(li.dataset.i));
  });
  paint();
  input.focus();
}
