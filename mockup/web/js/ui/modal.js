// One modal element, reused. Callers hand over a render function plus an
// action map; re-rendering in place is what the wizards are built on.

const overlay = document.getElementById("modal");
const titleEl = document.getElementById("modalTitle");
const bodyEl = document.getElementById("modalBody");
const footEl = document.getElementById("modalFoot");
const boxEl = overlay.querySelector(".modal-box");

let current = null;

/** config: { title, body, foot, actions, onPaint(bodyEl), onClose(),
 *  size: "wide" for a near-full-screen box, "large" for a roomy one }. */
export function openModal(config) {
  // Opening over an open modal replaces it, so let the old one clean up.
  if (current && current !== config && current.onClose) current.onClose();
  current = config;
  titleEl.textContent = config.title || "";
  boxEl.classList.toggle("modal-wide", config.size === "wide");
  boxEl.classList.toggle("modal-large", config.size === "large");
  paint();
  overlay.style.display = "flex";
  void overlay.offsetWidth; // force a frame so the transition runs
  overlay.classList.add("show");
  const focusable = bodyEl.querySelector("input,select,textarea");
  if (focusable) focusable.focus();
}

export function updateModal() {
  if (current) paint();
}

export function closeModal() {
  const closing = current;
  current = null;
  if (closing && closing.onClose) closing.onClose();
  overlay.classList.remove("show");
  setTimeout(() => {
    overlay.style.display = "none";
  }, 200);
}

export function isModalOpen() {
  return current !== null;
}

function paint() {
  bodyEl.innerHTML = typeof current.body === "function" ? current.body() : current.body || "";
  footEl.innerHTML = typeof current.foot === "function" ? current.foot() : current.foot || "";
  // Tri-state checkboxes can only be set from script.
  bodyEl.querySelectorAll("input[data-indeterminate]").forEach((el) => {
    el.indeterminate = true;
  });
  if (current.onPaint) current.onPaint(bodyEl);
}

// A native control has its own click behavior - opening a dropdown, ticking a
// box. Acting on its click would re-render the page out from under it and
// preventDefault() would cancel the interaction, so these are driven by
// `change` and everything else by `click`.
const NATIVE_CONTROLS = new Set(["SELECT", "INPUT", "TEXTAREA", "OPTION"]);

function wrongEventFor(target, type) {
  const isControl = NATIVE_CONTROLS.has(target.tagName);
  return isControl ? type !== "change" : type !== "click";
}

function dispatch(event) {
  if (!current) return;
  const target = event.target.closest("[data-act]");
  if (!target || !overlay.contains(target)) return;
  if (wrongEventFor(target, event.type)) return;
  const handler = (current.actions || {})[target.dataset.act];
  if (!handler) return;
  if (!NATIVE_CONTROLS.has(target.tagName)) event.preventDefault();
  handler(target, event);
}

overlay.addEventListener("click", (event) => {
  if (event.target === overlay || event.target.closest("[data-modal-close]")) {
    closeModal();
    return;
  }
  dispatch(event);
});
overlay.addEventListener("change", dispatch);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && current) closeModal();
});

/** Small yes/no prompt used before anything destructive. */
export function confirmModal({ title, message, confirmLabel, onConfirm, danger }) {
  openModal({
    title,
    body: () => `<p style="margin:0;font-size:13px;color:var(--text-secondary);">${message}</p>`,
    foot: () => `
      <button class="btn" data-modal-close>Cancel</button>
      <button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-act="confirm">${confirmLabel || "Confirm"}</button>`,
    actions: {
      confirm: async () => {
        closeModal();
        await onConfirm();
      },
    },
  });
}
