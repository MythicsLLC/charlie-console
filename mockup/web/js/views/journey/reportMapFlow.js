// The report mapping canvas: the component's key attributes on the left, a
// BI Publisher report's configured columns on the right, and a line for every
// column that feeds an attribute. Mappings are always { source: column,
// target: attribute } pairs; on the canvas the attribute node is React Flow's
// edge source (it's on the left) — toEdge/toPairs translate between the two. Built on React Flow — the only React in the console — so it's
// loaded from the CDN the first time this step opens, and nothing else pays
// for it. No JSX (there's no build step): components use React.createElement.
//
// It lives in the report mapping dialog (openReportMapEditor in
// workspaceDetail.js), which mounts it into its placeholder after each paint,
// seeded from the per-component draft that this writes back on every change.

import { esc } from "../../util.js";
import { toast } from "../../ui/toast.js";

const REACT = "https://esm.sh/react@18.3.1";
const REACT_DOM = "https://esm.sh/react-dom@18.3.1/client";
const XYFLOW = "https://esm.sh/@xyflow/react@12.3.6?deps=react@18.3.1,react-dom@18.3.1";
const XYFLOW_CSS = "https://cdn.jsdelivr.net/npm/@xyflow/react@12.3.6/dist/style.css";

let libs = null;
let root = null;
let mountToken = 0;

function loadLibs() {
  if (!document.querySelector(`link[href="${XYFLOW_CSS}"]`)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = XYFLOW_CSS;
    // Before our own sheets, so .rm-canvas overrides win on equal specificity.
    document.head.insertBefore(link, document.head.querySelector('link[href="/css/tokens.css"]'));
  }
  if (!libs) {
    libs = Promise.all([import(REACT), import(REACT_DOM), import(XYFLOW)])
      .then(([react, reactDom, rf]) => buildApp(react.default || react, reactDom.createRoot, rf));
    libs.catch(() => { libs = null; }); // let the next visit retry
  }
  return libs;
}

export function unmountReportFlow() {
  mountToken++;
  if (root) {
    root.unmount();
    root = null;
  }
}

/** Mount the canvas into `container`. props: { report, component, attributes,
 *  edges (starting pairs), savedEdges, onChange(pairs), onSave(pairs) }. */
export async function mountReportFlow(container, props) {
  unmountReportFlow();
  const token = mountToken;
  container.innerHTML = `<div class="rm-loading">Loading the mapping canvas…</div>`;
  let lib;
  try {
    lib = await loadLibs();
  } catch (err) {
    if (token === mountToken) {
      container.innerHTML = `<div class="rm-loading is-error">Couldn't load React Flow from the CDN
        (<span class="mono">${esc(err.message)}</span>). Check the network connection, then reopen this step.</div>`;
    }
    return;
  }
  // A rerender may have replaced the placeholder while the libraries loaded.
  if (token !== mountToken || !container.isConnected) return;
  container.innerHTML = "";
  root = lib.createRoot(container);
  root.render(lib.h(lib.MapperApp, props));
}

// -------------------------------------------------------------- helpers --

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const pairKey = (p) => `${p.source}->${p.target}`;
const sameSet = (a, b) => a.length === b.length && a.map(pairKey).sort().join() === b.map(pairKey).sort().join();

/** A column whose configured type doesn't suit the attribute it feeds: a
 *  date into a non-date attribute or the other way round, or anything but a
 *  number into a NUMBER attribute. Text into VARCHAR always fits. */
export function typeClash(column, attr) {
  if (!column || !attr) return false;
  if ((attr.type === "DATE") !== (column.type === "Date")) return true;
  return attr.type === "NUMBER" && column.type !== "Number";
}

/** Pair each unmapped attribute with one of the report's configured columns
 *  ({ name, label } from the Report Library's Columns tab, or bare names).
 *  In order, once underscores and case are ignored:
 *   1. the column name matches (SOURCE_SYSTEM_ID ↔ SourceSystemId);
 *   2. the display label matches (WORKER_SUFFIX labelled "Suffix" ↔ Suffix);
 *   3. one name contains the other — only with a column nothing uses yet,
 *      so LAST_NAME, already feeding LastName, isn't also guessed for
 *      PreviousLastName. */
export function autoMatch(columns, attributes, existing) {
  const cols = columns.map((c) => (typeof c === "string" ? { name: c, label: "" } : c));
  const taken = new Set(existing.map((p) => p.target));
  const used = new Set(existing.map((p) => p.source));
  const open = () => attributes.filter((a) => !taken.has(a.name));
  const out = [];
  const link = (column, attr) => {
    out.push({ source: column.name, target: attr.name });
    taken.add(attr.name);
    used.add(column.name);
  };
  const pass = (pick) => {
    for (const attr of open()) {
      const column = cols.find((c) => pick(c, norm(attr.name)));
      if (column) link(column, attr);
    }
  };
  pass((c, a) => norm(c.name) === a);
  pass((c, a) => !!c.label && norm(c.label) === a);
  pass((c, a) => {
    const n = norm(c.name);
    return !used.has(c.name) && Math.min(n.length, a.length) >= 6 && (n.includes(a) || a.includes(n));
  });
  return out;
}

// Canvas or table, remembered across remounts (every rerender remounts).
let lastView = "canvas";

// ---------------------------------------------------------------- React --

function buildApp(React, createRoot, RF) {
  const h = React.createElement;
  const { useState, useEffect, useMemo, useCallback } = React;
  const {
    ReactFlow, Background, Controls, Handle, Position,
    useNodesState, useEdgesState,
  } = RF;

  // One node per side, one row per field; each row carries its own handle.
  function TableNode({ data }) {
    const source = data.side === "source";
    return h("div", { className: `rm-node rm-${data.kind}` },
      h("div", { className: "rm-node-head" },
        h("div", { className: "rm-node-kicker" }, data.kicker),
        h("div", { className: "rm-node-title" }, data.title)),
      data.rows.map((row) => h("div", {
        key: row.id,
        className: `rm-row${row.sub ? " has-sub" : ""}${row.linked ? " is-linked" : ""}${row.warn ? " is-warn" : ""}${row.missing ? " is-missing" : ""}`,
        title: row.hint || undefined,
      },
        h("span", { className: "rm-row-text" },
          h("span", { className: "rm-row-label" }, row.label),
          row.sub ? h("span", { className: "rm-row-sub" }, row.sub) : null),
        row.meta ? h("span", { className: "rm-row-meta" }, row.meta) : null,
        h(Handle, {
          type: source ? "source" : "target",
          position: source ? Position.Right : Position.Left,
          id: row.id,
          className: "rm-handle",
        }))));
  }
  const nodeTypes = { table: TableNode };

  function toEdge(pair, attrByName, colByName) {
    const warn = typeClash(colByName.get(pair.source), attrByName.get(pair.target));
    return {
      id: pairKey(pair),
      source: "component", sourceHandle: pair.target,
      target: "report", targetHandle: pair.source,
      className: warn ? "rm-edge-warn" : "",
      label: warn ? "check type" : undefined,
    };
  }

  const toPairs = (edges) => edges.map((e) => ({ source: e.targetHandle, target: e.sourceHandle }));

  function MapperApp({ report, component, attributes, edges: startEdges, savedEdges, onChange, onSave }) {
    const attrByName = useMemo(() => new Map(attributes.map((a) => [a.name, a])), [attributes]);
    const colByName = useMemo(() => new Map(report.columns.map((c) => [c.name, c])), [report]);
    const [nodes, , onNodesChange] = useNodesState([
      { id: "component", type: "table", position: { x: 0, y: 0 }, deletable: false,
        data: { side: "source", kind: "component", kicker: "Component key attributes", title: component } },
      { id: "report", type: "table", position: { x: 440, y: 0 }, deletable: false,
        data: { side: "target", kind: "report", kicker: "BI Publisher report columns", title: report.name } },
    ]);
    const [edges, setEdges, onEdgesChange] = useEdgesState(startEdges.map((p) => toEdge(p, attrByName, colByName)));
    const pairs = useMemo(() => toPairs(edges), [edges]);
    const [saved, setSaved] = useState(savedEdges);

    useEffect(() => { onChange(pairs); }, [pairs]);

    // Row state (linked, type clash, required but unmapped) is derived from
    // the edges on every render rather than stored on the nodes.
    const shown = useMemo(() => {
      const bySource = new Map();
      const byTarget = new Map();
      pairs.forEach((p) => {
        bySource.set(p.source, [...(bySource.get(p.source) || []), p.target]);
        byTarget.set(p.target, p.source);
      });
      return nodes.map((node) => {
        if (node.id === "report") {
          return { ...node, data: { ...node.data, rows: report.columns.map((c) => ({
            id: c.name, label: c.name, sub: c.label && c.label !== c.name ? c.label : "", linked: bySource.has(c.name),
            meta: [c.type, bySource.has(c.name) ? `→ ${bySource.get(c.name).length}` : ""].filter(Boolean).join(" · "),
            hint: `${c.label || c.name}${bySource.has(c.name) ? ` — feeds ${bySource.get(c.name).join(", ")}` : " — drag to an attribute"}`,
          })) } };
        }
        return { ...node, data: { ...node.data, rows: attributes.map((a) => {
          const from = byTarget.get(a.name);
          return {
            id: a.name, label: a.name, linked: !!from,
            warn: from ? typeClash(colByName.get(from), a) : false,
            missing: !from && a.required,
            meta: [a.type, a.key ? "key" : "", a.required ? "req" : ""].filter(Boolean).join(" · "),
            hint: from ? `From ${from}` : a.required ? "Required — not mapped yet" : "Not mapped",
          };
        }) } };
      });
    }, [nodes, pairs, report, attributes]);

    // An attribute takes one column; a column can feed several. The
    // attribute is the edge's source handle, the column its target.
    const onConnect = useCallback((c) => {
      setEdges((eds) => [
        ...eds.filter((e) => e.sourceHandle !== c.sourceHandle),
        toEdge({ source: c.targetHandle, target: c.sourceHandle }, attrByName, colByName),
      ]);
    }, [attrByName, colByName]);

    const isValidConnection = useCallback((c) => c.source === "component" && c.target === "report", []);

    const [view, setViewState] = useState(lastView);
    const setView = (v) => { lastView = v; setViewState(v); };

    // The table view's way in: pick a report column for one attribute, or none.
    const setColumnFor = (attrName, colName) => {
      setEdges((eds) => [
        ...eds.filter((e) => e.sourceHandle !== attrName),
        ...(colName ? [toEdge({ source: colName, target: attrName }, attrByName, colByName)] : []),
      ]);
    };

    const table = () => {
      const byTarget = new Map(pairs.map((p) => [p.target, p.source]));
      return h("div", { className: "rm-table-wrap" },
        h("table", { className: "table rm-table" },
          h("thead", null, h("tr", null,
            h("th", null, `${component} key attribute`), h("th", null, "Type"),
            h("th", null, `${report.name} column`), h("th", null, ""))),
          h("tbody", null, attributes.map((a) => {
            const from = byTarget.get(a.name) || "";
            const col = colByName.get(from);
            const warn = from ? typeClash(col, a) : false;
            return h("tr", { key: a.name, className: warn ? "is-warn" : from ? "is-linked" : "" },
              h("td", null, h("span", { className: "mono" }, a.name),
                a.required && !from ? h("span", { className: "rm-req", title: "Required — not mapped yet" }, " *") : null),
              h("td", { className: "dim" }, [a.type, a.key ? "key" : "", a.required ? "req" : ""].filter(Boolean).join(" · ")),
              h("td", null, h("select", {
                value: from,
                onChange: (e) => setColumnFor(a.name, e.target.value),
                "aria-label": `Report column for ${a.name}`,
              },
                h("option", { value: "" }, "— Not mapped —"),
                report.columns.map((c) => h("option", { key: c.name, value: c.name },
                  `${c.name}${c.label && c.label !== c.name ? ` — ${c.label}` : ""} (${c.type})`)))),
              h("td", { className: "rm-table-flag" }, warn ? h("span", { className: "rm-flag warn" }, "check type")
                : from ? h("span", { className: "rm-ok" }, "✓") : null));
          }))));
    };

    const autoMap = () => {
      const found = autoMatch(report.columns, attributes, pairs);
      if (!found.length) {
        toast("No more columns match an attribute by name.");
        return;
      }
      setEdges((eds) => [...eds, ...found.map((p) => toEdge(p, attrByName, colByName))]);
      toast(`Auto-mapped ${found.length} ${found.length === 1 ? "attribute" : "attributes"} by name.`, "success");
    };

    const save = () => {
      setSaved(pairs);
      onSave(pairs);
    };

    const requiredOpen = attributes.filter((a) => a.required && !pairs.some((p) => p.target === a.name)).length;
    const clashes = pairs.filter((p) => typeClash(colByName.get(p.source), attrByName.get(p.target))).length;
    const dirty = !sameSet(pairs, saved);

    return h("div", { className: "rm-wrap" },
      h("div", { className: "rm-toolbar" },
        h("span", { className: "rm-count" },
          h("b", null, `${pairs.length} of ${attributes.length}`), " key attributes mapped",
          requiredOpen ? h("span", { className: "rm-flag" }, ` · ${requiredOpen} required unmapped`) : null,
          clashes ? h("span", { className: "rm-flag warn" }, ` · ${clashes} to check`) : null),
        h("span", { className: "rm-spacer" }),
        dirty ? h("span", { className: "rm-dirty" }, "Unsaved changes") : null,
        h("div", { className: "rm-view", role: "group", "aria-label": "View" },
          ["canvas", "table"].map((v) => h("button", {
            key: v, className: `rm-view-btn${view === v ? " active" : ""}`, onClick: () => setView(v),
            "aria-pressed": view === v,
          }, v === "canvas" ? "Canvas" : "Table"))),
        h("button", { className: "btn btn-sm", onClick: autoMap }, "Auto-map"),
        h("button", { className: "btn btn-sm", onClick: () => setEdges([]), disabled: !pairs.length }, "Clear"),
        h("button", { className: "btn btn-sm btn-primary", onClick: save, disabled: !dirty }, "Save mapping")),
      view === "table" ? table() : h("div", { className: "rm-flow" },
        h(ReactFlow, {
          nodes: shown, edges, nodeTypes,
          onNodesChange, onEdgesChange, onConnect, isValidConnection,
          fitView: true, fitViewOptions: { padding: 0.12 },
          minZoom: 0.3, maxZoom: 1.6,
          deleteKeyCode: ["Backspace", "Delete"],
          connectionLineStyle: { strokeWidth: 2 },
        },
        h(Background, { gap: 18, size: 1 }),
        h(Controls, { showInteractive: false }))));
  }

  return { h, createRoot, MapperApp };
}
