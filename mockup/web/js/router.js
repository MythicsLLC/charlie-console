// Hash routing, nav rendering, and one delegated event listener for the
// whole content area. Pages never attach their own listeners: they emit
// data-act attributes and expose a matching `actions` map.

import { PAGES } from "./pages/index.js";
import { store } from "./store.js";
import { api, getUser, setUser } from "./api.js";
import { esc, byId } from "./util.js";
import { initTheme, toggleTheme, isDark } from "./theme.js";
import { initNav, toggleNav } from "./nav.js";
import { toast, toastError } from "./ui/toast.js";
import { confirmModal, closeModal } from "./ui/modal.js";
import { closeContextMenu } from "./ui/contextMenu.js";
import { openPalette } from "./ui/palette.js";
import { dockBrowser } from "./views/dark/workbench.js";
import { setBoView } from "./views/boScreen.js";

const content = byId("content");

export const ctx = {
  /** Re-render the current page from the cache we already hold. */
  rerender,
  /** Re-fetch from the server, then re-render. Use after any mutation. */
  async reload() {
    await store.refresh();
    renderNav();
    rerender();
  },
  go,
  toast,
  toastError,
};

function allowedPages() {
  const role = store.isCustomer ? "customer" : store.isAdmin ? "admin" : "analyst";
  return PAGES.filter((page) => page.roles.includes(role));
}

/** `#/workspaces/3` -> { id: "workspaces", param: "3" }. */
function route() {
  const raw = (location.hash || "").replace(/^#\/?/, "");
  const [id, param] = raw.split("/");
  return { id: id || "", param: param || null };
}

function currentPage() {
  const allowed = allowedPages();
  return allowed.find((page) => page.id === route().id) || allowed[0];
}

export function go(id, param) {
  const target = "#/" + id + (param ? "/" + param : "");
  if (location.hash === target) rerender();
  else location.hash = target;
}

function renderNav() {
  const active = currentPage();
  const pages = allowedPages();
  // Group headers only earn their space when there is more than one group:
  // an analyst sees a single flat list.
  const groups = [...new Set(pages.map((p) => p.group).filter(Boolean))];
  const showHeaders = groups.length > 1;

  // Each group is wrapped so the dark theme's top bar can show it as one entry
  // with its pages in a flyout; the sidebar lays the wrappers out as if they
  // weren't there (display:contents).
  const item = (page) => `<a class="nav-item${page === active ? " active" : ""}" href="#/${page.id}">
        <span class="nav-icon">${page.icon}</span>${esc(page.label(store))}
      </a>`;
  let html = "";
  for (let i = 0; i < pages.length;) {
    const group = showHeaders ? pages[i].group : null;
    if (!group) {
      html += item(pages[i++]);
      continue;
    }
    const members = [];
    while (i < pages.length && pages[i].group === group) members.push(pages[i++]);
    html += `<div class="nav-group${members.includes(active) ? " has-active" : ""}">
        <div class="nav-group-label">${esc(group)}</div>
        <div class="nav-group-items" data-label="${esc(group)}">${members.map(item).join("")}</div>
      </div>`;
  }
  byId("nav").innerHTML = html;

  const session = store.session;
  byId("avatar").textContent = (session.username || "?")[0].toUpperCase();
  byId("accountName").textContent = session.username;
  byId("accountRole").textContent = session.role;

  const chip = byId("roleChip");
  chip.textContent = session.role;
  chip.className = "role-chip" + (session.isAdmin ? " admin" : store.isCustomer ? " customer" : "");

  byId("resetBtn").style.display = session.isAdmin ? "" : "none";

  const picker = byId("accountPicker");
  const accounts = (store.data && store.data.accounts) || [];
  picker.innerHTML = accounts
    .map(
      (account) =>
        `<option value="${esc(account.username)}"${account.username === session.username ? " selected" : ""}>${esc(account.username)} — ${esc(account.role)}</option>`
    )
    .join("");
}

function setCrumb(parts) {
  byId("crumb").innerHTML =
    '<span class="breadcrumb-home">⌂</span>' +
    parts
      .map((part, i) => (i === parts.length - 1 ? `<b>${esc(part)}</b>` : `<span>${esc(part)}</span>`))
      .join('<span class="breadcrumb-sep">›</span>');
}

function rerender() {
  const page = currentPage();
  // Pages read the route segment themselves, so a deep link survives a reload.
  store.route = route();
  if (!page) {
    content.innerHTML = '<div class="empty-note">Nothing available for this account.</div>';
    return;
  }
  setCrumb(page.crumb(store));
  // Dark mode is a different layout, not just a palette: a page that has
  // one supplies renderDark (and, optionally, fillDark / mountDark). Actions
  // are shared, so both layouts emit the same data-act names.
  const dark = isDark() && !!page.renderDark;
  const fillOpt = dark ? (page.fillDark === undefined ? true : page.fillDark) : page.fill;
  // A page that manages its own internal scrolling asks to fill the viewport;
  // everything else flows and lets .content scroll.
  const fill = typeof fillOpt === "function" ? fillOpt(store) : !!fillOpt;
  const html = dark ? page.renderDark(store, ctx) : page.render(store, ctx);
  content.innerHTML = `<div class="page${fill ? " fill" : ""}${dark ? " dk-page" : ""}">${html}</div>`;
  content.querySelectorAll("input[data-indeterminate]").forEach((el) => {
    el.indeterminate = true;
  });
  const mount = dark && page.mountDark ? page.mountDark : page.mount;
  if (mount) mount(content, store, ctx);
}

// In dark mode the page's own top strip goes away and its controls (role,
// theme, reseed) join the global bar; in light mode they're put back exactly
// where they were.
const topActions = document.querySelector(".topbar-actions");
const topActionsHome = topActions.parentNode;
function placeChrome() {
  const bar = document.querySelector(".sidebar");
  if (isDark()) bar.insertBefore(topActions, bar.querySelector(".sidebar-foot"));
  else if (topActions.parentNode !== topActionsHome) topActionsHome.appendChild(topActions);
}

// Jump anywhere: every page this account can open, every workspace, and
// every component in each workspace. Dark mode only (Ctrl/⌘+K or the bar).
function paletteItems() {
  const items = allowedPages().map((page) => ({
    kind: "Page", label: page.label(store), hint: page.group || "", run: () => go(page.id),
  }));
  for (const workspace of store.workspaces) {
    items.push({ kind: "Workspace", label: workspace.name, hint: store.podOf(workspace)?.name || "",
      run: () => go("workspaces", workspace.id) });
    for (const module of Object.keys(workspace.structure)) {
      for (const bo of Object.keys(workspace.structure[module])) {
        for (const component of workspace.structure[module][bo]) {
          items.push({
            kind: "Component", label: component, hint: `${workspace.name} › ${module} › ${bo}`,
            run: () => {
              setBoView(false);
              store.select({ wsId: workspace.id, module, bo, component });
              dockBrowser(workspace.id);
              go("workspaces", workspace.id);
            },
          });
        }
      }
    }
  }
  return items;
}
function showPalette() {
  if (isDark()) openPalette(paletteItems());
}
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    if (!isDark()) return;
    event.preventDefault();
    showPalette();
  }
});
window.addEventListener("themechange", () => {
  placeChrome();
  rerender();
});

// -- one listener for every page ------------------------------------------
// A native control has its own click behavior - opening a dropdown, ticking a
// box. Acting on its click would re-render the page out from under it and
// preventDefault() would cancel the interaction, so these are driven by
// `change` and everything else by `click`.
const NATIVE_CONTROLS = new Set(["SELECT", "INPUT", "TEXTAREA", "OPTION"]);

function wrongEventFor(target, type) {
  const isControl = NATIVE_CONTROLS.has(target.tagName);
  return isControl ? type !== "change" : type !== "click";
}

async function dispatch(event) {
  const target = event.target.closest("[data-act]");
  if (!target || !content.contains(target)) return;
  if (wrongEventFor(target, event.type)) return;
  const page = currentPage();
  const handler = page && page.actions ? page.actions[target.dataset.act] : null;
  if (!handler) return;
  if (!NATIVE_CONTROLS.has(target.tagName)) event.preventDefault();
  try {
    await handler(target, store, ctx, event);
  } catch (err) {
    toastError(err);
  }
}

content.addEventListener("click", dispatch);
content.addEventListener("change", dispatch);

// Right-click menus opt in the same way click actions do — a `data-ctx`
// attribute plus a matching entry in the page's `contextActions` map.
async function dispatchContext(event) {
  const target = event.target.closest("[data-ctx]");
  if (!target || !content.contains(target)) {
    closeContextMenu();
    return;
  }
  const page = currentPage();
  const handler = page && page.contextActions ? page.contextActions[target.dataset.ctx] : null;
  if (!handler) {
    closeContextMenu();
    return;
  }
  event.preventDefault();
  try {
    await handler(target, store, ctx, event);
  } catch (err) {
    toastError(err);
  }
}

content.addEventListener("contextmenu", dispatchContext);

window.addEventListener("hashchange", () => {
  renderNav();
  rerender();
});

// -- chrome outside the content area --------------------------------------
function wireChrome() {
  byId("themeToggle").addEventListener("click", toggleTheme);
  byId("paletteBtn").addEventListener("click", showPalette);
  byId("navToggle").addEventListener("click", toggleNav);

  byId("accountPicker").addEventListener("change", async (event) => {
    setUser(event.target.value);
    store.sel = { wsId: null, module: null, bo: null, component: null };
    try {
      await ctx.reload();
      const allowed = allowedPages();
      if (!allowed.find((page) => page.id === route().id)) {
        go(allowed[0].id);
      }
      toast(`Signed in as ${getUser()}`);
    } catch (err) {
      toastError(err);
    }
  });

  byId("resetBtn").addEventListener("click", () => {
    confirmModal({
      title: "Reseed demo data",
      message:
        "This throws away every pod, workspace, rule and run you have created locally and restores <b>data/seed.json</b>.",
      confirmLabel: "Reseed",
      danger: true,
      onConfirm: async () => {
        try {
          await api.reset();
          store.sel = { wsId: null, module: null, bo: null, component: null };
          await ctx.reload();
          toast("Demo data restored");
        } catch (err) {
          toastError(err);
        }
      },
    });
  });
}

export async function boot() {
  initTheme();
  placeChrome();
  initNav();
  wireChrome();
  content.innerHTML = '<div class="loading">Loading console…</div>';
  try {
    await store.refresh();
  } catch (err) {
    content.innerHTML = `<div class="empty-note">Could not reach the API.<br><span class="mono">${esc(err.message)}</span></div>`;
    return;
  }
  renderNav();
  const allowed = allowedPages();
  if (!allowed.find((page) => page.id === route().id)) {
    location.hash = "#/" + allowed[0].id;
  }
  store.route = route();
  renderNav();
  rerender();
}
