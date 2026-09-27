// Shared inline fragments. Deliberately few: a label earns its place only when
// it tells the reader something they would otherwise have to go and find out.
import { esc } from "../util.js";

const TONES = {
  Healthy: "success",
  Connected: "success",
  Passed: "success",
  Succeeded: "success",
  "Completed with errors": "warning",
  "In progress": "accent",
  Queued: "accent",
  Down: "danger",
  Failed: "danger",
  "Not tested": "",
  Approved: "success",
  Configured: "accent",
  Draft: "",
  "Pending re-approval": "accent",
};

export function userChip(username) {
  if (!username) return '<span class="dim">—</span>';
  const admin = username === "admin" ? " admin" : "";
  return `<span class="user-chip${admin}"><span class="dot">${esc(username[0].toUpperCase())}</span>${esc(username)}</span>`;
}

export function podChip(pod) {
  if (!pod) return '<span class="pod-chip dim">unassigned</span>';
  return `<span class="pod-chip">${esc(pod.name)}</span>`;
}

/** The only status control in the UI. */
export function statePill(label) {
  const tone = TONES[label] === undefined ? "" : TONES[label];
  return `<span class="pill ${tone}"><span class="pill-dot"></span>${esc(label)}</span>`;
}
