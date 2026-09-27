// Dark-theme layouts for the simpler pages: Overview as a home screen, and
// Workspaces, Run history, Users and AI assistant as list/detail splits.
// Each emits the same data-act names as its light layout, so the page's
// existing actions do the work; row selection goes through dkPick.

import { esc, relTime, plural, countStructure } from "../../util.js";
import { statePill, userChip, podChip } from "../../ui/chips.js";
import { hdlFor } from "../../hdl.js";
import { runDetail } from "../../pages/runs.js";
import { progress, factsFor } from "../journey/status.js";
import { splitView, detailHead, facts, pick, chosen } from "./split.js";

const dot = (status) => (status === "Passed" || status === "Succeeded" ? "ok" : status === "Failed" ? "bad" : "");

// ------------------------------------------------------------- overview --

function resumeCard(store) {
  const workspace = store.workspace(store.sel.wsId);
  const { module, bo, component } = store.sel;
  if (!workspace || !component) return "";
  const { done, total } = progress(factsFor(store, workspace, module, bo, component));
  return `<a class="dk-resume" href="#/workspaces/${workspace.id}">
    <span class="dk-kicker">Pick up where you left off</span>
    <span class="dk-resume-title">${esc(component)}</span>
    <span class="dk-resume-path">${esc(workspace.name)} › ${esc(module)} › ${esc(bo)}</span>
    <span class="dk-bar"><i style="width:${Math.round((done / total) * 100)}%"></i></span>
    <span class="dk-resume-foot"><span>${done} of ${total} steps done</span><span class="dk-link">Resume ›</span></span>
  </a>`;
}

export function darkOverview(store) {
  const unconnected = store.pods.filter((p) => !p.oracleUser).length;
  const unused = store.rules.filter((r) => store.ruleUsage(r) === 0).length;
  const workspaces = store.workspaces.map((w) => {
    const all = [...store.componentsIn(w)];
    const validated = all.filter((c) => hdlFor(c).validated).length;
    const pod = store.podOf(w);
    return `<a class="dk-ws-row" href="#/workspaces/${w.id}">
      <span class="dk-ws-name">${esc(w.name)}</span>
      <span class="dk-ws-pod">${podChip(pod)}</span>
      <span class="dk-ws-progress"><span class="dk-bar"><i style="width:${all.length ? Math.round((validated / all.length) * 100) : 0}%"></i></span>
        <span class="dim">${validated}/${all.length} validated</span></span>
      <span class="dk-chev" aria-hidden="true">›</span>
    </a>`;
  }).join("");
  const runs = store.runs.slice(0, 6).map((run) => `<li class="dk-run">
      <span class="dk-dot ${dot(run.status)}" title="${esc(run.status)}"></span>
      <span class="dk-run-text"><b>${esc(run.component)}</b><span class="dim">${esc(store.workspaceName(run.workspaceId))}</span></span>
      <span class="dim">${esc(relTime(run.at))}</span>
    </li>`).join("");
  return `<div class="dk-home">
    <header class="dk-home-head">
      <div><h1>Overview</h1><p>Where things stand across every pod and workspace.</p></div>
      <button class="btn btn-primary" data-act="newWorkspace">New workspace</button>
    </header>
    <div class="dk-home-grid">
      <div class="dk-home-main">
        ${resumeCard(store)}
        <section class="dk-card">
          <h3 class="dk-section-title">Workspaces</h3>
          ${workspaces || `<div class="dk-empty">No workspaces yet.</div>`}
        </section>
      </div>
      <aside class="dk-home-side">
        <section class="dk-card">
          <h3 class="dk-section-title">At a glance</h3>
          ${facts([
            ["Workspaces", `${store.workspaces.length}`],
            ["Pods", `${store.pods.length}${unconnected ? ` <span class="dim">· ${unconnected} without credentials</span>` : ""}`],
            ["Rules", `${store.rules.length}${unused ? ` <span class="dim">· ${unused} unused</span>` : ""}`],
            ["Validation runs", `${store.runs.length}`],
          ])}
        </section>
        <section class="dk-card">
          <div class="dk-card-head"><h3 class="dk-section-title">Recent runs</h3><a class="dk-link" href="#/runs">All runs ›</a></div>
          ${runs ? `<ul class="dk-runs">${runs}</ul>` : `<div class="dk-empty">Nothing has been validated yet.</div>`}
        </section>
      </aside>
    </div>
  </div>`;
}

// ----------------------------------------------------------- workspaces --

function workspacePreview(store, workspace) {
  const admin = store.isAdmin;
  const pod = store.podOf(workspace);
  const counts = countStructure(workspace.structure);
  const all = [...store.componentsIn(workspace)];
  const validated = all.filter((c) => hdlFor(c).validated).length;
  const rules = store.appliedRules(workspace.id).length;
  const outline = Object.keys(workspace.structure).map((module) => {
    const bos = workspace.structure[module];
    return `<div class="dk-outline-group"><h4>${esc(module)}</h4>
      <ul>${Object.keys(bos).map((bo) => `<li><span>${esc(bo)}</span>
        <span class="dim">${plural(bos[bo].length, "component")}</span></li>`).join("")}</ul></div>`;
  }).join("");
  return `${detailHead({
      kicker: pod ? esc(pod.customer) : "",
      title: esc(workspace.name),
      sub: `${podChip(pod)} ${pod ? esc(pod.env) : ""}`,
      actions: `<a class="btn btn-primary" href="#/workspaces/${workspace.id}">Open workspace</a>`,
    })}
    <div class="dk-metrics">
      <div><b>${validated}<span>/${all.length}</span></b><span>components validated</span></div>
      <div><b>${counts.bos}</b><span>business objects</span></div>
      <div><b>${rules}</b><span>rules applied</span></div>
    </div>
    <section class="dk-card"><h3 class="dk-section-title">Structure</h3><div class="dk-outline">${outline ||
      `<div class="dk-empty">No structure yet.</div>`}</div></section>
    <div class="dk-actions-row">
      <button class="btn" data-act="structure" data-id="${workspace.id}">${admin ? "Edit structure" : "View structure"}</button>
      ${admin ? `<button class="btn" data-act="clone" data-id="${workspace.id}">Clone</button>
        <button class="btn btn-danger" data-act="remove" data-id="${workspace.id}">Delete</button>` : ""}
    </div>`;
}

export function darkWorkspaces(store) {
  const admin = store.isAdmin;
  const current = pick(store.workspaces, chosen("workspaces"));
  const items = store.workspaces.map((w) => {
    const pod = store.podOf(w);
    return {
      act: "dkPick", data: { page: "workspaces", id: w.id }, active: current && w.id === current.id,
      title: esc(w.name), sub: esc(pod ? `${pod.name} · ${pod.env}` : "No pod"),
      meta: esc(countStructure(w.structure).components),
    };
  });
  return splitView({
    title: admin ? "Workspaces" : "My workspaces",
    intro: admin ? "Each pairs a pod with part of the HDL catalog." : "Open one to start working.",
    tools: admin ? `<button class="btn btn-sm btn-primary" data-act="new">New</button>` : "",
    groups: [{ items }],
    empty: admin ? "No workspaces yet. Create one to get started." : "Nothing has been assigned to you yet.",
    detail: current ? workspacePreview(store, current) : `<div class="dk-empty">Pick a workspace.</div>`,
  });
}

// ------------------------------------------------------------------ runs --

export function darkRuns(store) {
  const current = pick(store.runs, chosen("runs"));
  const items = store.runs.map((run) => ({
    act: "dkPick", data: { page: "runs", id: run.id }, active: current && run.id === current.id,
    dot: dot(run.status), title: `${esc(run.component)} <span class="dim">#${run.id}</span>`,
    sub: esc(store.workspaceName(run.workspaceId)), meta: esc(relTime(run.at)),
  }));
  const flagged = current ? (current.results || []).reduce((n, r) => n + (r.findings || 0), 0) : 0;
  return splitView({
    title: "Run history",
    intro: store.isAdmin ? "Every validation run, newest first." : "Your validation runs.",
    groups: [{ items }],
    empty: "No runs recorded yet.",
    detail: current
      ? `${detailHead({
          kicker: esc(store.workspaceName(current.workspaceId)),
          title: `Run #${current.id}`,
          sub: esc(current.component),
        })}
        ${facts([
          ["Result", `${statePill(current.status)}${flagged ? ` <span class="dim">${plural(flagged, "finding")}</span>` : ""}`],
          ["Records checked", esc(current.records)],
          store.isAdmin ? ["Run by", userChip(current.executed_by)] : null,
          ["When", esc(relTime(current.at))],
        ])}
        <section class="dk-card"><h3 class="dk-section-title">Rule results</h3>${runDetail(current)}</section>`
      : `<div class="dk-empty">Pick a run.</div>`,
  });
}

// ----------------------------------------------------------------- users --

export function darkUsers(store) {
  const current = pick(store.users, chosen("users"));
  const items = store.users.map((user) => ({
    act: "dkPick", data: { page: "users", id: user.id }, active: current && user.id === current.id,
    title: esc(user.username), sub: esc(user.role),
  }));
  const opens = (user) => (user.allWorkspaces
    ? `<span class="dim">Every workspace</span>`
    : user.workspaces.length
      ? `<ul class="dk-plain">${user.workspaces.map((id) => `<li>${esc(store.workspaceName(id))}</li>`).join("")}</ul>`
      : `<span class="dim">Nothing yet</span>`);
  const loads = (user) => (user.allWorkspaces
    ? `<span class="dim">Every pod</span>`
    : (user.loadPods || []).length
      ? `<ul class="dk-plain">${user.loadPods.map((id) => { const p = store.pod(id); return `<li>${esc(p ? p.name : "—")}</li>`; }).join("")}</ul>`
      : `<span class="dim">No pods</span>`);
  return splitView({
    title: "Users",
    intro: "Access is granted per workspace.",
    tools: `<button class="btn btn-sm btn-primary" data-act="add">Add</button>`,
    groups: [{ items }],
    detail: current
      ? `${detailHead({
          kicker: esc(current.role),
          title: esc(current.username),
          actions: `<button class="btn btn-primary" data-act="edit" data-id="${current.id}">Change access</button>`,
        })}
        ${current.role === "Customer"
          ? facts([["Sees uploads for", (current.customerPods || []).length
              ? `<ul class="dk-plain">${current.customerPods.map((id) => { const p = store.pod(id); return `<li>${esc(p ? p.name : "—")}</li>`; }).join("")}</ul>`
              : `<span class="dim">No pods yet</span>`], ["Console access", "Upload dashboard only"]])
          : facts([["Can open", opens(current)], ["Can load lookups from", loads(current)]])}
        <div class="dk-actions-row"><button class="btn btn-danger" data-act="remove" data-id="${current.id}">Delete user</button></div>`
      : `<div class="dk-empty">Pick a user.</div>`,
  });
}

// ---------------------------------------------------------- AI assistant --

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function darkModels(store) {
  const cap = store.data.aiCapability || {};
  const models = store.data.aiModels;
  const sel = chosen("models") || "status";
  const current = sel === "status" ? null : pick(models, sel);
  const items = [{
    act: "dkPick", data: { page: "models", id: "status" }, active: !current,
    dot: cap.ready ? "ok" : "warn", title: "Status", sub: cap.ready ? "Claude available" : "Local fallback",
  }];
  const modelItems = models.map((m) => ({
    act: "dkPick", data: { page: "models", id: m.id }, active: current && m.id === current.id,
    title: esc(m.name), sub: esc(m.role), meta: m.isDefault ? `<span class="pill success">Active</span>` : "",
  }));
  const detail = current
    ? `${detailHead({
        kicker: `<span class="mono">${esc(current.modelId)}</span>`,
        title: esc(current.name),
        sub: esc(current.role),
        actions: current.isDefault
          ? `<span class="pill success"><span class="pill-dot"></span>Active</span>`
          : `<button class="btn btn-primary" data-act="activate" data-id="${esc(current.id)}">Use this model</button>`,
      })}
      ${facts([
        ["Effort", current.modelId.startsWith("claude-haiku")
          ? `<span class="dim">Not adjustable</span>`
          : `<select class="tree-select dk-inline-select" data-act="effort" data-id="${esc(current.id)}">
              ${EFFORTS.map((e) => `<option${e === current.effort ? " selected" : ""}>${e}</option>`).join("")}</select>`],
      ])}
      <p class="dk-note">Generated SQL is checked against the component's schema before it can be saved:
        unknown tables and anything that writes are rejected.</p>`
    : `${detailHead({
        title: "Status",
        sub: esc(cap.note || ""),
        actions: `<span class="pill ${cap.ready ? "success" : "warning"}"><span class="pill-dot"></span>${
          cap.ready ? "Claude available" : "Local fallback"}</span>`,
      })}
      ${facts([
        ["anthropic SDK", cap.sdk ? "Installed" : `<span class="dim">Missing</span> · <span class="mono">pip3 install anthropic</span>`],
        ["Credential", cap.apiKey ? "Found" : `<span class="dim">Not set</span> · <span class="mono">export ANTHROPIC_API_KEY=…</span>`],
      ])}
      ${cap.lastError ? `<div class="verdict err">${esc(cap.lastError)}</div>` : ""}
      <p class="dk-note">Without a credential, a local template generator stands in for Claude.</p>`;
  return splitView({
    title: "AI assistant",
    intro: "Turns plain English into verified SQL.",
    groups: [{ items }, { label: "Models", items: modelItems }],
    detail,
  });
}
