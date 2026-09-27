import test from "node:test";
import assert from "node:assert/strict";
import {
  CODE_GROUPS, MAX_RULES, SetupError, parseCodes, blankSetup, normalizeSetup, toExport, summarize,
} from "../web/js/miscSetupData.js";

const valid = () => ({
  version: 1,
  actionCodes: { hire: ["HIRE"], rehire: ["REHIRE"], termination: ["TERMINATION"], globalTransfer: ["GLB_TRANSFER"] },
  statusMapping: { rules: [{ ifActionCodes: ["HIRE", "REHIRE"], then: "ACTIVE" }], else: "INACTIVE" },
});

const rejects = (raw, message) =>
  assert.throws(() => normalizeSetup(raw), (err) => err instanceof SetupError && err.message === message);

test("the four action code groups", () => {
  assert.deepEqual(CODE_GROUPS.map((g) => g.key), ["hire", "rehire", "termination", "globalTransfer"]);
});

test("parseCodes trims, upper-cases, de-duplicates and drops blanks", () => {
  assert.deepEqual(parseCodes(" hire , Rehire,, HIRE ,\nglb_transfer "), ["HIRE", "REHIRE", "GLB_TRANSFER"]);
  assert.deepEqual(parseCodes(""), []);
  assert.deepEqual(parseCodes(undefined), []);
  assert.deepEqual(parseCodes(["a", " a", "b"]), ["A", "B"]);
});

test("blankSetup has every group empty and no rules", () => {
  const blank = blankSetup();
  assert.equal(blank.version, 1);
  for (const { key } of CODE_GROUPS) assert.deepEqual(blank.actionCodes[key], []);
  assert.deepEqual(blank.statusMapping, { rules: [], else: "" });
});

test("a valid setup passes through unchanged", () => {
  assert.deepEqual(normalizeSetup(valid()), valid());
});

test("normalizeSetup cleans codes and text", () => {
  const raw = valid();
  raw.actionCodes.hire = [" hire ", "HIRE"];
  raw.statusMapping.else = "  INACTIVE ";
  const clean = normalizeSetup(raw);
  assert.deepEqual(clean.actionCodes.hire, ["HIRE"]);
  assert.equal(clean.statusMapping.else, "INACTIVE");
});

test("missing action code groups become empty lists", () => {
  const raw = valid();
  delete raw.actionCodes.rehire;
  assert.deepEqual(normalizeSetup(raw).actionCodes.rehire, []);
});

test("completely empty rules are dropped", () => {
  const raw = valid();
  raw.statusMapping.rules.push({ ifActionCodes: [], then: "" });
  assert.equal(normalizeSetup(raw).statusMapping.rules.length, 1);
});

test("clear errors for a bad file", () => {
  rejects(null, "The file must contain a JSON object");
  rejects([], "The file must contain a JSON object");
  rejects({ ...valid(), version: 2 }, "version must be 1");
  rejects({ version: 1 }, "actionCodes is missing");
  rejects({ ...valid(), actionCodes: { hire: "HIRE" } }, "actionCodes.hire must be a list of codes");
  rejects({ ...valid(), actionCodes: { hire: [1] } }, "actionCodes.hire must be a list of codes");
  rejects({ ...valid(), statusMapping: undefined }, "statusMapping is missing");
  rejects({ ...valid(), statusMapping: { rules: {}, else: "" } }, "statusMapping.rules must be a list");
  rejects({ ...valid(), statusMapping: { rules: [], else: 5 } }, "statusMapping.else must be text");
  rejects({ ...valid(), statusMapping: { rules: [7], else: "" } }, "statusMapping.rules[0] must be an object");
  rejects({ ...valid(), statusMapping: { rules: [{ ifActionCodes: ["A"], then: 3 }], else: "" } },
    "statusMapping.rules[0].then must be text");
});

test("a half-filled rule is an error that names the rule", () => {
  const half = (rule) => ({ ...valid(), statusMapping: { rules: [valid().statusMapping.rules[0], rule], else: "" } });
  rejects(half({ ifActionCodes: ["X"], then: "" }), "Rule 2 has action codes but no result value");
  rejects(half({ ifActionCodes: [], then: "ACTIVE" }), "Rule 2 has a result value but no action codes");
});

test("too many rules is rejected", () => {
  const rules = Array.from({ length: MAX_RULES + 1 }, () => ({ ifActionCodes: ["A"], then: "B" }));
  rejects({ ...valid(), statusMapping: { rules, else: "" } }, `Use at most ${MAX_RULES} rules`);
});

test("export then import round-trips and records the pod", () => {
  const exported = toExport(valid(), "ACME-UAT");
  assert.equal(exported.pod, "ACME-UAT");
  assert.equal(exported.version, 1);
  const { pod, ...setup } = JSON.parse(JSON.stringify(exported));
  assert.deepEqual(normalizeSetup(setup), valid());
});

test("export is a copy, not a reference", () => {
  const setup = valid();
  const exported = toExport(setup, "P");
  exported.actionCodes.hire.push("X");
  assert.deepEqual(setup.actionCodes.hire, ["HIRE"]);
});

test("summary", () => {
  assert.equal(summarize(valid()), "4 of 4 action codes set · 1 rule · else → INACTIVE");
  assert.equal(summarize(blankSetup()), "0 of 4 action codes set · 0 rules · else → not set");
});
