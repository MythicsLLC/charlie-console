const KEY = "charlie-nav-collapsed";

function shell() {
  return document.querySelector(".shell");
}

function paint() {
  const btn = document.getElementById("navToggle");
  if (!btn) return;
  const collapsed = shell().classList.contains("nav-collapsed");
  btn.setAttribute("aria-label", collapsed ? "Show navigation" : "Hide navigation");
  btn.title = collapsed ? "Show navigation" : "Hide navigation";
}

export function initNav() {
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (err) {
    /* ignore */
  }
  if (saved === "1") shell().classList.add("nav-collapsed");
  paint();
}

export function toggleNav() {
  const collapsed = shell().classList.toggle("nav-collapsed");
  try {
    localStorage.setItem(KEY, collapsed ? "1" : "0");
  } catch (err) {
    /* ignore */
  }
  paint();
}
