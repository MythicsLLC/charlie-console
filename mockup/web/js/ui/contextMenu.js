// A small floating menu positioned at the pointer, reused across callers the
// same way modal.js reuses one dialog element. Items are
// {label, icon, danger, disabled, onSelect} or {divider: true}.

import { esc } from "../util.js";

const el = document.getElementById("ctxMenu");
let items = null;

export function isContextMenuOpen() {
  return items !== null;
}

export function closeContextMenu() {
  items = null;
  el.classList.remove("show");
}

export function openContextMenu(x, y, list) {
  items = list;
  el.innerHTML = list
    .map((item, i) =>
      item.divider
        ? `<div class="ctx-menu-sep"></div>`
        : `<button class="ctx-menu-item${item.danger ? " danger" : ""}" data-i="${i}"${item.disabled ? " disabled" : ""}>
             <span class="ctx-menu-icon">${item.icon || ""}</span>${esc(item.label)}
           </button>`
    )
    .join("");
  el.classList.add("show");
  // Clamp to the viewport so a menu opened near an edge never overflows it.
  const rect = el.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

el.addEventListener("click", (event) => {
  const btn = event.target.closest(".ctx-menu-item");
  if (!btn || btn.disabled || !items) return;
  const item = items[Number(btn.dataset.i)];
  closeContextMenu();
  if (item && item.onSelect) item.onSelect();
});

document.addEventListener("click", (event) => {
  if (items && !el.contains(event.target)) closeContextMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && items) closeContextMenu();
});
window.addEventListener("scroll", () => closeContextMenu(), true);
window.addEventListener("blur", closeContextMenu);
