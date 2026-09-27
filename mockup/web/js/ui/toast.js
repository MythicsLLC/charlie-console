let timer;

export function toast(message, kind) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = "toast show" + (kind ? ` ${kind}` : "");
  clearTimeout(timer);
  timer = setTimeout(() => {
    el.className = "toast";
  }, kind === "error" ? 4200 : 2600);
}

export function toastError(err) {
  toast(err && err.message ? err.message : String(err), "error");
}
