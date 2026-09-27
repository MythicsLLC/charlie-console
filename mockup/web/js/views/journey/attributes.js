// The attribute table: which columns load, which are required, which are keys,
// with the lookup and transformation each one uses. Moved out of
// workspaceDetail.js unchanged in behaviour.

import { esc, plural } from "../../util.js";

function attributeSwitch(store, attr, field) {
  const on = !!attr[field];
  if (!store.isAdmin) {
    return `<span class="switch is-locked${on ? " on" : ""}" title="Set by an administrator"><i></i></span>`;
  }
  return `<span class="switch${on ? " on" : ""}" data-act="toggleAttr"
    data-attribute="${esc(attr.name)}" data-field="${field}" data-value="${on ? "0" : "1"}"
    role="switch" aria-checked="${on}" tabindex="0"><i></i></span>`;
}

// UI-only paging, per session. Not part of the store because nothing here is
// saved server-side — switching workspaces or reloading resets it.
export const hdlPage = { page: 1, pageSize: 10 };

function lookupCell(attr) {
  if (!attr.lookupValue) return `<span class="dim">–</span>`;
  return `<button class="tag tag-btn" data-act="inspectLookup" data-attribute="${esc(attr.name)}" title="View lookup values">${esc(attr.lookupValue)}</button>`;
}

function transformCell(attr) {
  if (!attr.dataTransformation) return `<span class="dim">–</span>`;
  return `<button class="tag tag-btn" data-act="inspectTransform" data-attribute="${esc(attr.name)}">${esc(attr.dataTransformation)}</button>`;
}


export function attributesTable(store, workspace) {
  const component = store.sel.component;
  const all = store.attributesFor(component);

  const pageCount = Math.max(1, Math.ceil(all.length / hdlPage.pageSize));
  hdlPage.page = Math.min(hdlPage.page, pageCount);
  const start = (hdlPage.page - 1) * hdlPage.pageSize;
  const rows = all.slice(start, start + hdlPage.pageSize);

  return `
    <div class="panel-header">
      <div><h2>${esc(component)} attributes</h2><p>${plural(all.length, "attribute")}</p></div>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr>
        <th>Attribute</th><th>Type</th><th>Required</th><th>Key</th>
        <th>Lookup</th><th>Transform</th><th>Include</th>
      </tr></thead>
      <tbody>
      ${rows.map((attr) => `<tr>
        <td class="mono"><b>${esc(attr.name)}</b></td>
        <td class="dim">${esc(attr.type.toLowerCase())}</td>
        <td>${attributeSwitch(store, attr, "required")}</td>
        <td>${attributeSwitch(store, attr, "key")}</td>
        <td>${lookupCell(attr)}</td>
        <td>${transformCell(attr)}</td>
        <td>${attributeSwitch(store, attr, "included")}</td>
      </tr>`).join("")}
      </tbody>
    </table></div>
    <div class="table-foot">
      <div class="page-size">Rows per page
        ${[10, 25, 50].map((n) => `<button class="page-size-opt${hdlPage.pageSize === n ? " active" : ""}"
          data-act="setPageSize" data-size="${n}">${n}</button>`).join("")}
      </div>
      <div class="dim">${all.length ? `${start + 1}–${Math.min(start + hdlPage.pageSize, all.length)} of ${all.length}` : "0 of 0"}</div>
    </div>
    <div class="tab-note">
      How <b>${esc(workspace.name)}</b> loads this component, saved per workspace.
      ${store.isAdmin ? "" : "Only an administrator can change these."}
    </div>`;
}
