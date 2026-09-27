// The customer dashboard: the only page a Customer account sees. Everything
// on it is that customer's own pods' uploads — the server sends nothing else
// (see _customer_state in server/api.py) — laid out to answer, at a glance:
// is our data landing, how much, and what went wrong.
//
// It speaks to the customer: a greeting and one plain sentence on how their
// data is doing, the people loading it, each pod's health, and the loads as
// a day-by-day story.
//
// Chart rules (dataviz): outcome colours are status colours, which never carry
// meaning alone — every outcome also has an icon and words; the one chart is
// a single series (loads per day), with a per-bar tooltip and a table view.

import { esc, plural, relTime, byId } from "../util.js";
import { api } from "../api.js";
import { openUploadDialog, resultLine } from "../views/pushStatus.js";

const content = byId("content");
const RANGES = [7, 14, 30];
const CHART_H = 180;

let refreshTimer = null;
let podFilter = "all"; // "all" or a pod id: the whole dashboard follows it
let range = 14;        // days in the chart
let chartWidth = 640;  // last measured, so a re-render doesn't jump
let chartDays = [];
let chartObserver = null;
let introKey = null;   // replay the count-up only when what's shown changes

const uploadsOf = (store) => store.data.uploads || [];
const isRunning = (u) => u.status === "In progress";
const finished = (list) => list.filter((u) => !isRunning(u));
const sum = (list, key) => list.reduce((n, u) => n + (u.counts ? u.counts[key] : 0), 0);
const fmt = (n) => n.toLocaleString();
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** The last `count` days, oldest first, each with its loads. */
function byDay(uploads, count) {
  const days = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    days.push({ date: d, key: dayKey(d), pushes: [] });
  }
  const index = new Map(days.map((d) => [d.key, d]));
  for (const u of uploads) {
    const day = index.get(dayKey(new Date(Date.parse(u.startedAt))));
    if (day) day.pushes.push(u);
  }
  return days;
}

const breakdown = (pushes) => {
  const n = (s) => pushes.filter((u) => u.status === s).length;
  return [["succeeded", n("Succeeded")], ["with errors", n("Completed with errors")], ["failed", n("Failed")],
    ["in progress", n("In progress")]].filter(([, c]) => c).map(([l, c]) => `${c} ${l}`).join(" · ") || "No loads";
};

const dayLabel = (d) => d.toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** Drawn at the width it's shown at (see mount's ResizeObserver), so text
 *  stays its real size and a wider chart earns more day labels. */
function chart(days, W = chartWidth) {
  const H = CHART_H, PAD_L = 30, PAD_B = 24, PAD_T = 12;
  const max = Math.max(1, ...days.map((d) => d.pushes.length));
  const plotW = W - PAD_L, plotH = H - PAD_B - PAD_T;
  const slot = plotW / days.length;
  const barW = Math.max(4, Math.min(32, slot * 0.62));
  const every = Math.max(1, Math.ceil(58 / slot)); // one label per ~58px
  const y = (v) => PAD_T + plotH - (v / max) * plotH;
  const r = 4;
  const bars = days.map((d, i) => {
    const x = PAD_L + i * slot + (slot - barW) / 2;
    const v = d.pushes.length;
    const top = y(v);
    // Rounded at the data end only, square on the baseline.
    const bar = v ? `<path class="dash-bar" d="M${x},${H - PAD_B} V${top + r} Q${x},${top} ${x + r},${top}
      H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${H - PAD_B} Z"/>` : "";
    const label = (days.length - 1 - i) % every === 0
      ? `<text class="dash-tick" x="${x + barW / 2}" y="${H - 6}" text-anchor="middle">${esc(dayLabel(d.date))}</text>` : "";
    // A hit target the full column tall, bigger than the mark.
    return `${bar}${label}<rect class="dash-hit" x="${PAD_L + i * slot}" y="${PAD_T}" width="${slot}" height="${plotH}"
      data-tip="${esc(`${dayLabel(d.date)}: ${plural(v, "load")}. ${breakdown(d.pushes)}`)}"
      tabindex="0" aria-label="${esc(`${dayLabel(d.date)}: ${plural(v, "load")}. ${breakdown(d.pushes)}`)}"></rect>`;
  }).join("");
  return `<svg class="dash-chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"
    aria-label="Loads per day over the last ${days.length} days">
    <line class="dash-gridline" x1="${PAD_L}" x2="${W}" y1="${PAD_T}" y2="${PAD_T}"/>
    <text class="dash-tick" x="${PAD_L - 8}" y="${PAD_T + 4}" text-anchor="end">${max}</text>
    <line class="dash-axis" x1="${PAD_L}" x2="${W}" y1="${H - PAD_B}" y2="${H - PAD_B}"/>
    <text class="dash-tick" x="${PAD_L - 8}" y="${H - PAD_B + 4}" text-anchor="end">0</text>
    ${bars}
  </svg>`;
}

// ------------------------------------------------------------ the page --

const ICON = { Succeeded: "✓", "Completed with errors": "!", Failed: "✕", "In progress": "◌" };
const TONE = { Succeeded: "is-ok", "Completed with errors": "is-warn", Failed: "is-bad", "In progress": "is-live" };

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** One plain sentence on how the customer's data is doing. */
function headline(uploads, done, ok, attention, running) {
  if (!uploads.length) return "Nothing has been loaded into your pods yet. When your team pushes data, you'll see every load here as it happens.";
  if (running.length) return `${running.length === 1 ? "A load is" : `${running.length} loads are`} landing right now — you can watch ${running.length === 1 ? "it" : "them"} step by step below.`;
  const recent = done.slice(0, 5);
  const cleanRecent = recent.filter((u) => u.status === "Succeeded").length;
  if (!attention.length) return `Everything is landing cleanly: ${cleanRecent === recent.length ? "all" : cleanRecent} of your last ${plural(recent.length, "load")} went in without a single error.`;
  return `${cleanRecent} of your last ${plural(recent.length, "load")} went in cleanly, and ${attention.length === 1 ? "one needs" : `${attention.length} need`} a look.`;
}

/** Healthy / Needs attention / Quiet, from a pod's latest load. */
function podHealth(last) {
  if (!last) return { label: "Quiet", tone: "is-quiet", note: "No loads yet" };
  if (isRunning(last)) return { label: "Loading now", tone: "is-live", note: `${last.phase}…` };
  if (last.status === "Succeeded") return { label: "Healthy", tone: "is-ok", note: "Last load went in cleanly" };
  return { label: "Needs attention", tone: "is-warn", note: last.status === "Failed" ? "Last load didn't reach the pod" : "Last load had record errors" };
}

function ring(pct) {
  const r = 52, c = 2 * Math.PI * r;
  return `<svg class="dash-ring" viewBox="0 0 120 120" aria-hidden="true">
    <circle cx="60" cy="60" r="${r}" class="dash-ring-track"/>
    <circle cx="60" cy="60" r="${r}" class="dash-ring-fill" stroke-dasharray="${((pct / 100) * c).toFixed(1)} ${c.toFixed(1)}"/>
  </svg>`;
}

/** "Worker.dat landed in ACME-UAT", in the customer's words. */
function sentence(u) {
  const file = `<b class="mono">${esc(u.fileName)}</b>`;
  const pod = `<b>${esc(u.podName)}</b>`;
  if (isRunning(u)) return `${file} is loading into ${pod}`;
  if (u.status === "Succeeded") return `${file} landed in ${pod}`;
  if (u.status === "Failed") return `${file} couldn't reach ${pod}`;
  return `${file} landed in ${pod} with record errors`;
}

function dayHeading(iso) {
  const d = new Date(Date.parse(iso)); d.setHours(0, 0, 0, 0);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((t - d) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}

const clock = (iso) => new Date(Date.parse(iso)).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function render(store) {
  const all = uploadsOf(store);
  if (podFilter !== "all" && !store.pods.some((p) => p.id === podFilter)) podFilter = "all";
  const focus = podFilter === "all" ? null : store.pods.find((p) => p.id === podFilter);
  const uploads = focus ? all.filter((u) => u.podId === focus.id) : all;
  const done = finished(uploads);
  const ok = done.filter((u) => u.status === "Succeeded").length;
  const running = uploads.filter(isRunning);
  const attention = done.filter((u) => u.status !== "Succeeded");
  const rate = done.length ? Math.round((ok / done.length) * 100) : 0;
  const week = uploads.filter((u) => Date.now() - Date.parse(u.startedAt) < 7 * 86400000).length;
  const days = byDay(uploads, range);
  chartDays = days;
  const customer = store.pods[0] ? store.pods[0].customer : store.session.username;
  const last = uploads[0];

  // The people loading this customer's data.
  const people = new Map();
  for (const u of uploads) {
    if (!people.has(u.startedBy)) people.set(u.startedBy, { name: u.startedBy, loads: 0, last: u.startedAt, records: 0 });
    const p = people.get(u.startedBy);
    p.loads += 1;
    p.records += u.counts ? u.counts.loaded : 0;
  }
  const team = [...people.values()].map((p) => `<li class="dash-person">
      <span class="dash-avatar" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span>
      <div class="dash-person-text"><b>${esc(p.name)}</b>
        <span class="dim">${plural(p.loads, "load")} · ${fmt(p.records)} ${p.records === 1 ? "record" : "records"} · last ${esc(relTime(p.last))}</span></div>
    </li>`).join("");

  const pods = store.pods.map((pod) => {
    const mine = all.filter((u) => u.podId === pod.id);
    const h = podHealth(mine[0]);
    const on = focus && focus.id === pod.id;
    return `<button class="dash-pod ${h.tone}${on ? " is-focus" : ""}${focus && !on ? " is-dim" : ""}"
        data-act="setPod" data-pod="${on ? "all" : pod.id}" aria-pressed="${!!on}"
        title="${on ? "Show all your pods" : `Show only ${esc(pod.name)}`}">
      <div class="dash-pod-head"><b>${esc(pod.name)}</b><span class="badge">${esc(pod.env)}</span></div>
      <div class="dash-health"><span class="dash-health-dot" aria-hidden="true"></span><b>${h.label}</b></div>
      <div class="dim dash-health-note">${esc(h.note)}${mine[0] ? ` · ${esc(relTime(mine[0].startedAt))}` : ""}</div>
      <dl class="dash-pod-facts">
        <div><dt>Loads</dt><dd>${mine.length}</dd></div>
        <div><dt>Records in</dt><dd>${fmt(sum(mine, "loaded"))}</dd></div>
        <div><dt>In error</dt><dd>${fmt(sum(mine, "errors"))}</dd></div>
      </dl>
    </button>`;
  }).join("");

  const chips = store.pods.length > 1 ? `<div class="dash-filter" role="group" aria-label="Show">
      <button class="dash-chip${focus ? "" : " is-on"}" data-act="setPod" data-pod="all" aria-pressed="${!focus}">All pods</button>
      ${store.pods.map((p) => `<button class="dash-chip${focus && focus.id === p.id ? " is-on" : ""}" data-act="setPod"
        data-pod="${p.id}" aria-pressed="${!!(focus && focus.id === p.id)}">${esc(p.name)}</button>`).join("")}
    </div>` : "";

  // Activity, as a story grouped by day.
  let feed = "";
  let heading = null;
  for (const u of uploads.slice(0, 12)) {
    const h = dayHeading(u.startedAt);
    if (h !== heading) { feed += `<li class="dash-day">${esc(h)}</li>`; heading = h; }
    feed += `<li><button class="dash-event ${TONE[u.status]}" data-act="openUpload" data-id="${u.id}">
      <span class="dash-event-icon" aria-hidden="true">${ICON[u.status]}</span>
      <span class="dash-event-text"><span>${sentence(u)}</span>
        <span class="dim">${esc(u.module)} › ${esc(u.bo)} · ${esc(resultLine(u))} · by ${esc(u.startedBy)}</span></span>
      <span class="dash-event-time">${esc(clock(u.startedAt))}</span>
    </button></li>`;
  }

  const groups = new Map();
  for (const u of uploads) {
    const key = `${u.podName}|${u.bo}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(u);
  }
  const objects = [...groups.values()].map((list) => `<li class="dash-object">
      <span class="dash-event-icon ${TONE[list[0].status]}" aria-hidden="true">${ICON[list[0].status]}</span>
      <div class="dash-object-text"><b>${esc(list[0].bo)}</b>
        <span class="dim">${esc(list[0].podName)} · ${plural(list.length, "load")} · last ${esc(relTime(list[0].startedAt))}</span></div>
      <div class="dash-object-nums"><b>${fmt(sum(list, "loaded"))}</b><span>in</span>
        ${sum(list, "errors") ? `<b class="is-bad">${fmt(sum(list, "errors"))}</b><span>errors</span>` : ""}</div>
    </li>`).join("");

  return `<div class="dash">
    <header class="dash-hero">
      <div class="dash-hero-text">
        <div class="dash-kicker">${esc(greeting())}, ${esc(customer)}</div>
        <h1>${esc(headline(uploads, done, ok, attention, running))}</h1>
        <div class="dash-hero-meta">
          ${running.length ? `<span class="dash-live"><span class="push-dot"></span>Live — updating as it lands</span>` : ""}
          <span>${focus ? `Showing <b>${esc(focus.name)}</b> only` : `${plural(store.pods.length, "pod")}: ${store.pods.map((p) => esc(p.name)).join(", ")}`}</span>
          ${last ? `<span>Last load ${esc(relTime(last.startedAt))}</span>` : ""}
        </div>
        ${chips}
      </div>
      <div class="dash-hero-ring" role="img" aria-label="${rate}% of finished loads went in cleanly">
        ${ring(rate)}
        <div class="dash-ring-label"><b><span data-count="${rate}">${rate}</span><i>%</i></b><span>landed cleanly</span></div>
      </div>
    </header>

    <section class="dash-kpis" aria-label="Totals">
      <div class="dash-kpi"><span>Loads</span><b data-count="${uploads.length}">${uploads.length}</b><small>${week} this week</small></div>
      <div class="dash-kpi"><span>Records loaded</span><b data-count="${sum(uploads, "loaded")}">${fmt(sum(uploads, "loaded"))}</b><small>into ${focus ? esc(focus.name) : "your pods"}</small></div>
      <div class="dash-kpi"><span>Records in error</span><b data-count="${sum(uploads, "errors")}">${fmt(sum(uploads, "errors"))}</b>
        <small>${attention.length ? `across ${plural(attention.length, "load")}` : "none — nicely done"}</small></div>
      <div class="dash-kpi"><span>Your team</span><b data-count="${people.size}">${people.size}</b><small>${people.size === 1 ? "person" : "people"} loading your data</small></div>
    </section>

    <div class="dash-grid">
      <section class="dash-card dash-chart-card">
        <div class="dash-card-head"><h2>Loads per day</h2>
          <div class="dash-range" role="group" aria-label="Range">${RANGES.map((n) => `<button class="dash-range-btn${n === range ? " is-on" : ""}"
            data-act="setRange" data-range="${n}" aria-pressed="${n === range}">${n} days</button>`).join("")}</div></div>
        <div class="dash-chart-wrap"><div class="dash-chart-host">${chart(days)}</div><div class="dash-tip" role="status" hidden></div></div>
        <details class="dash-table-toggle"><summary>Show as a table</summary>
          <table class="table dash-table"><thead><tr><th>Day</th><th class="num">Loads</th><th>Outcome</th></tr></thead>
            <tbody>${days.slice().reverse().map((d) => `<tr><td>${esc(dayLabel(d.date))}</td>
              <td class="num">${d.pushes.length}</td><td class="dim">${esc(breakdown(d.pushes))}</td></tr>`).join("")}</tbody></table>
        </details>
      </section>
      <section class="dash-card">
        <div class="dash-card-head"><h2>Your team</h2><span class="dim">Who's loading your data</span></div>
        ${team ? `<ul class="dash-team">${team}</ul>` : `<div class="empty-note">No one has loaded anything yet.</div>`}
      </section>
    </div>

    <section class="dash-pods" aria-label="Your pods">${pods || `<div class="empty-note">No pods are assigned to this account yet.</div>`}</section>

    <div class="dash-grid dash-grid-even">
      <section class="dash-card">
        <div class="dash-card-head"><h2>What's been happening</h2><span class="dim">Open one to see every step</span></div>
        ${feed ? `<ol class="dash-feed">${feed}</ol>` : `<div class="empty-note">Nothing has been loaded yet.</div>`}
      </section>
      <section class="dash-card">
        <div class="dash-card-head"><h2>By business object</h2><span class="dim">What's gone in</span></div>
        ${objects ? `<ul class="dash-objects">${objects}</ul>` : `<div class="empty-note">Nothing yet.</div>`}
      </section>
    </div>
  </div>`;
}

const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Count the headline numbers up and fill the ring — on arrival and when the
 *  pod or range changes, not on every live refresh. */
function intro() {
  const key = `${podFilter}|${range}`;
  if (key === introKey || reduceMotion()) { introKey = key; return; }
  introKey = key;
  const nums = [...content.querySelectorAll(".dash [data-count]")];
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 700);
    const ease = 1 - Math.pow(1 - t, 3);
    for (const el of nums) el.textContent = fmt(Math.round(Number(el.dataset.count) * ease));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  const fill = content.querySelector(".dash-ring-fill");
  if (fill) {
    const target = fill.getAttribute("stroke-dasharray");
    fill.style.transition = "none";
    fill.setAttribute("stroke-dasharray", `0 ${target.split(" ")[1]}`);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      fill.style.transition = "";
      fill.setAttribute("stroke-dasharray", target);
    }));
  }
}

function mount(el, store, ctx) {
  intro();
  // The chart follows its own width: sidebar collapsed or expanded, window
  // resized — it redraws at the new size rather than stretching.
  const host = content.querySelector(".dash-chart-host");
  if (chartObserver) chartObserver.disconnect();
  if (host && window.ResizeObserver) {
    let frame = 0;
    chartObserver = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry.contentRect.width);
      if (!w || Math.abs(w - chartWidth) < 2) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        chartWidth = w;
        if (host.isConnected) host.innerHTML = chart(chartDays, w);
      });
    });
    chartObserver.observe(host);
  }
  // One tooltip for the chart, following the hovered or focused column.
  const wrap = content.querySelector(".dash-chart-wrap");
  if (wrap) {
    const tip = wrap.querySelector(".dash-tip");
    const show = (target) => {
      if (!target || !target.dataset.tip) { tip.hidden = true; return; }
      const box = target.getBoundingClientRect();
      const host = wrap.getBoundingClientRect();
      tip.textContent = target.dataset.tip;
      tip.hidden = false;
      const left = Math.min(Math.max(box.left - host.left + box.width / 2, 90), host.width - 90);
      tip.style.left = `${left}px`;
    };
    wrap.addEventListener("mouseover", (e) => show(e.target.closest(".dash-hit")));
    wrap.addEventListener("focusin", (e) => show(e.target.closest(".dash-hit")));
    wrap.addEventListener("mouseleave", () => { tip.hidden = true; });
    wrap.addEventListener("focusout", () => { tip.hidden = true; });
  }
  // Keep moving while anything is running.
  clearTimeout(refreshTimer);
  if (uploadsOf(store).some(isRunning)) {
    refreshTimer = setTimeout(async () => {
      if (!location.hash.startsWith("#/dashboard")) return;
      try {
        store.data.uploads = await api.listUploads();
        ctx.rerender();
      } catch (err) { /* try again on the next render */ }
    }, 3000);
  }
}

export default {
  id: "dashboard",
  icon: "▦",
  group: null,
  roles: ["customer"],
  label: () => "Dashboard",
  crumb: () => ["Upload dashboard"],
  render,
  // Dark mode uses the same dashboard; the theme restyles it.
  renderDark: render,
  fillDark: false,
  mount,
  mountDark: mount,
  actions: {
    openUpload(el, store, ctx) {
      openUploadDialog(store, ctx, Number(el.dataset.id));
    },
    setPod(el, store, ctx) {
      podFilter = el.dataset.pod === "all" ? "all" : Number(el.dataset.pod);
      ctx.rerender();
    },
    setRange(el, store, ctx) {
      range = Number(el.dataset.range);
      ctx.rerender();
    },
  },
};
