// The dark theme's list/detail layout, after macOS System Settings: a list of
// things on the left, the chosen one on the right, each pane scrolling on its
// own. Pages keep their own selection and build both halves; this only lays
// them out, so every page's split view looks and behaves the same.

import { esc } from "../../util.js";

/**
 * title / intro: the list pane's heading and one line under it.
 * tools: HTML beside the heading (usually the "add" button).
 * filter: optional HTML above the list (a search box or select).
 * groups: [{ label?, items: [{ act, data, title, sub, meta, dot, active }] }]
 *   — `act` + `data` ({ id: 3 } → data-id="3") make the row clickable.
 * detail: HTML for the right pane.
 * empty: shown in place of the list when every group is empty.
 */
export function splitView({ title, intro = "", tools = "", filter = "", groups, detail, empty = "Nothing here yet." }) {
  const rows = (item) => {
    const data = Object.entries(item.data || {}).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("");
    return `<button class="dk-row${item.active ? " is-active" : ""}" data-act="${esc(item.act)}"${data}
        ${item.active ? 'aria-current="true"' : ""}>
      ${item.dot ? `<span class="dk-dot ${esc(item.dot)}" aria-hidden="true"></span>` : ""}
      <span class="dk-row-text">
        <span class="dk-row-title">${item.title}</span>
        ${item.sub ? `<span class="dk-row-sub">${item.sub}</span>` : ""}
      </span>
      ${item.meta ? `<span class="dk-row-meta">${item.meta}</span>` : ""}
    </button>`;
  };
  const any = groups.some((g) => g.items.length);
  return `<div class="dk-split">
    <aside class="dk-list" aria-label="${esc(title)}">
      <div class="dk-list-head">
        <div><h1>${esc(title)}</h1>${intro ? `<p>${intro}</p>` : ""}</div>
        ${tools}
      </div>
      ${filter ? `<div class="dk-list-filter">${filter}</div>` : ""}
      <div class="dk-list-body">
        ${any
          ? groups.filter((g) => g.items.length).map((g) => `
              ${g.label ? `<div class="dk-group-label">${g.label}</div>` : ""}
              <div class="dk-group">${g.items.map(rows).join("")}</div>`).join("")
          : `<div class="dk-empty">${empty}</div>`}
      </div>
    </aside>
    <section class="dk-detail">${detail}</section>
  </div>`;
}

/** The right pane's heading block: title, a line of context, and actions. */
export function detailHead({ kicker = "", title, sub = "", actions = "" }) {
  return `<header class="dk-detail-head">
    <div>
      ${kicker ? `<div class="dk-kicker">${kicker}</div>` : ""}
      <h2>${title}</h2>
      ${sub ? `<p>${sub}</p>` : ""}
    </div>
    ${actions ? `<div class="dk-detail-actions">${actions}</div>` : ""}
  </header>`;
}

/** A plain label/value list, the settings-pane staple. */
export function facts(rows) {
  return `<dl class="dk-facts">${rows.filter(Boolean).map(([k, v]) =>
    `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}

/** Keep a page's remembered selection pointing at something that exists. */
export function pick(list, id, key = "id") {
  return list.find((x) => String(x[key]) === String(id)) || list[0] || null;
}

// Each split page remembers what's selected, by page id, for the session.
const selections = {};
export const chosen = (page) => selections[page];

/** The shared row action: rows carry data-page and data-id. Every page with
 *  a split view lists it in its actions map as `dkPick`. */
export function dkPick(el, store, ctx) {
  selections[el.dataset.page] = el.dataset.id;
  ctx.rerender();
}
