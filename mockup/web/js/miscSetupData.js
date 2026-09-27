// The shape of a pod's miscellaneous setup and the rules for a valid one.
// Pure (no DOM), so it can be unit tested and shared by the dialog, the JSON
// import and the JSON export. server/api.py applies the same rules on save, so
// the messages here and there are worded alike.

export const CODE_GROUPS = [
  { key: "hire", label: "Hire", placeholder: "HIRE" },
  { key: "rehire", label: "Rehire", placeholder: "REHIRE" },
  { key: "termination", label: "Termination", placeholder: "TERMINATION" },
  { key: "globalTransfer", label: "Global transfer", placeholder: "GLB_TRANSFER" },
];

export const MAX_RULES = 20;

export class SetupError extends Error {}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** "hire, Rehire ,,HIRE" -> ["HIRE", "REHIRE"]. Accepts a list or comma/newline text. */
export function parseCodes(input) {
  const parts = Array.isArray(input) ? input : String(input == null ? "" : input).split(/[,\n]/);
  const codes = [];
  for (const part of parts) {
    const code = String(part).trim().toUpperCase();
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

export function blankSetup() {
  const actionCodes = {};
  for (const { key } of CODE_GROUPS) actionCodes[key] = [];
  return { version: 1, actionCodes, statusMapping: { rules: [], else: "" } };
}

function codeList(value, path) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((code) => typeof code !== "string")) {
    throw new SetupError(`${path} must be a list of codes`);
  }
  return parseCodes(value);
}

function text(value, path) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new SetupError(`${path} must be text`);
  return value.trim();
}

/** Validate and clean a setup (from the dialog or an imported file). Throws SetupError. */
export function normalizeSetup(raw) {
  if (!isObject(raw)) throw new SetupError("The file must contain a JSON object");
  if (raw.version !== 1) throw new SetupError("version must be 1");
  if (!isObject(raw.actionCodes)) throw new SetupError("actionCodes is missing");
  if (!isObject(raw.statusMapping)) throw new SetupError("statusMapping is missing");

  const actionCodes = {};
  for (const { key } of CODE_GROUPS) actionCodes[key] = codeList(raw.actionCodes[key], `actionCodes.${key}`);

  const mapping = raw.statusMapping;
  if (!Array.isArray(mapping.rules)) throw new SetupError("statusMapping.rules must be a list");
  if (mapping.rules.length > MAX_RULES) throw new SetupError(`Use at most ${MAX_RULES} rules`);

  const rules = [];
  mapping.rules.forEach((rule, i) => {
    const at = `statusMapping.rules[${i}]`;
    if (!isObject(rule)) throw new SetupError(`${at} must be an object`);
    const ifActionCodes = codeList(rule.ifActionCodes, `${at}.ifActionCodes`);
    const then = text(rule.then, `${at}.then`);
    if (!ifActionCodes.length && !then) return; // an untouched row
    if (!ifActionCodes.length) throw new SetupError(`Rule ${i + 1} has a result value but no action codes`);
    if (!then) throw new SetupError(`Rule ${i + 1} has action codes but no result value`);
    rules.push({ ifActionCodes, then });
  });

  return { version: 1, actionCodes, statusMapping: { rules, else: text(mapping.else, "statusMapping.else") } };
}

/** The file that gets downloaded: the setup plus the pod it came from. */
export function toExport(setup, podName) {
  const copy = JSON.parse(JSON.stringify(setup));
  return { version: 1, pod: podName, actionCodes: copy.actionCodes, statusMapping: copy.statusMapping };
}

export function summarize(setup) {
  const filled = CODE_GROUPS.filter(({ key }) => setup.actionCodes[key].length).length;
  const rules = setup.statusMapping.rules.filter((rule) => rule.ifActionCodes.length && rule.then).length;
  const other = setup.statusMapping.else;
  return `${filled} of ${CODE_GROUPS.length} action codes set · ${rules} ${rules === 1 ? "rule" : "rules"} · else → ${other || "not set"}`;
}
