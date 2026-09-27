const KEY = "charlie-theme";

function prefersDark() {
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function effective() {
  return document.documentElement.getAttribute("data-theme") || (prefersDark() ? "dark" : "light");
}

/** Dark mode has its own page layouts (each page's renderDark), so the
 *  router asks this rather than reading the attribute itself. */
export function isDark() {
  return effective() === "dark";
}

function paint() {
  // The resolved scheme, whether it came from the toggle or the OS, so layout
  // CSS that differs by theme (the dark top bar) needs a single selector.
  document.documentElement.setAttribute("data-scheme", effective());
  const btn = document.getElementById("themeToggle");
  if (btn) btn.textContent = effective() === "dark" ? "☀️" : "🌙";
}

export function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (err) {
    /* ignore */
  }
  if (saved === "light" || saved === "dark") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  paint();
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      paint();
      window.dispatchEvent(new Event("themechange"));
    });
  }
}

export function toggleTheme() {
  const next = effective() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem(KEY, next);
  } catch (err) {
    /* ignore */
  }
  paint();
  window.dispatchEvent(new Event("themechange"));
}
