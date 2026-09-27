import test from "node:test";
import assert from "node:assert/strict";
import { hdlFor } from "../web/js/hdl.js";
import {
  STEPS, stepStatus, validateBlockers, progress, firstTodoIndex,
} from "../web/js/views/journey/status.js";

// hdl state is global by component name, so every test uses its own name.
const facts = (component, extra = {}) => ({ component, activeRules: 0, ...extra });
const states = (f) => Object.fromEntries(STEPS.map((s) => [s.id, stepStatus(s.id, f).state]));

test("there are nine steps in the agreed order", () => {
  assert.deepEqual(STEPS.map((s) => s.id), [
    "bulkExcel", "attributes", "keys", "excel",
    "oracle", "reportMap", "rules", "validate", "review",
  ]);
});

test("a fresh component", () => {
  const f = facts("T_Fresh");
  assert.deepEqual(states(f), {
    bulkExcel: "todo", attributes: "todo", keys: "todo", excel: "todo",
    oracle: "skipped", reportMap: "optional", rules: "optional", validate: "todo", review: "todo",
  });
  assert.equal(firstTodoIndex(f), 0);
  assert.deepEqual(progress(f), { done: 1, total: 9 });
});

test("bulk Excel is done once a workbook is uploaded for the business object", () => {
  const f = facts("T_Bulk");
  assert.equal(stepStatus("bulkExcel", f).state, "todo");
  hdlFor("T_Bulk").sourceFile = "Worker_bulk.xlsx";
  assert.equal(stepStatus("bulkExcel", f).state, "done");
  assert.equal(stepStatus("bulkExcel", f).note, "Worker_bulk.xlsx");
});

test("oracle is optional for Assignment and done once fetched", () => {
  const f = facts("Assignment");
  assert.equal(stepStatus("oracle", f).state, "optional");
  hdlFor("Assignment").oracleFetched = true;
  assert.equal(stepStatus("oracle", f).state, "done");
  hdlFor("Assignment").oracleFetched = false;
});

test("rules are done once an active rule is attached, with a plural note", () => {
  assert.equal(stepStatus("rules", facts("T_Rules")).state, "optional");
  const one = stepStatus("rules", facts("T_Rules", { activeRules: 1 }));
  const two = stepStatus("rules", facts("T_Rules", { activeRules: 2 }));
  assert.equal(one.state, "done");
  assert.equal(one.note, "1 active rule");
  assert.equal(two.note, "2 active rules");
});

test("validate is blocked by the three mandatory steps, and unblocks one at a time", () => {
  const f = facts("T_Block");
  assert.deepEqual(validateBlockers(f).map((b) => [b.id, b.step]),
    [["bulkExcel", 1], ["keys", 3], ["excel", 4]]);
  hdlFor("T_Block").sourceFile = "Worker_bulk.xlsx";
  assert.deepEqual(validateBlockers(f).map((b) => b.id), ["keys", "excel"]);
  hdlFor("T_Block").sourceKeyValues.push({ key: "PersonNumber", value: "{PersonNumber}" });
  assert.deepEqual(validateBlockers(f).map((b) => b.id), ["excel"]);
  hdlFor("T_Block").excelTransformed = true;
  assert.deepEqual(validateBlockers(f), []);
});

test("an already validated component has no blockers", () => {
  hdlFor("T_Seeded").validated = true;
  assert.deepEqual(validateBlockers(facts("T_Seeded")), []);
  assert.equal(stepStatus("validate", facts("T_Seeded")).state, "done");
});

test("firstTodoIndex skips optional steps", () => {
  const s = hdlFor("T_Skip");
  s.sourceFile = "Worker_bulk.xlsx";
  s.attributesReviewed = true;
  s.sourceKeyValues.push({ key: "K", value: "v" });
  // rules is optional, so the next real task after keys is the Excel transform (index 3).
  assert.equal(firstTodoIndex(facts("T_Skip")), 3);
});

test("report mapping is optional, done once a mapping is saved, and never blocks validate", () => {
  const f = facts("T_ReportMap");
  assert.equal(stepStatus("reportMap", f).state, "optional");
  hdlFor("T_ReportMap").reportMapping = {
    reportId: 1, reportName: "Worker Delta Extract",
    edges: [{ source: "PERSON_NUMBER", target: "PersonNumber" }, { source: "LAST_NAME", target: "LastName" }],
  };
  assert.equal(stepStatus("reportMap", f).state, "done");
  assert.equal(stepStatus("reportMap", f).note, "2 attributes mapped from Worker Delta Extract");
  assert.ok(!validateBlockers(f).some((b) => b.id === "reportMap"));
});

test("a finished journey", () => {
  const s = hdlFor("T_Done");
  Object.assign(s, {
    sourceFile: "Worker_bulk.xlsx",
    sourceKeyValues: [{ key: "K", value: "v" }], attributesReviewed: true,
    excelTransformed: true, validated: true, datReviewed: true,
    reportMapping: { reportId: 1, reportName: "R", edges: [{ source: "A", target: "B" }] },
  });
  const f = facts("T_Done", { activeRules: 1 });
  assert.deepEqual(progress(f), { done: 9, total: 9 });
  assert.equal(firstTodoIndex(f), -1);
});
