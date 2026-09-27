import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDatFile, DatParseError, goldenTemplateFor, mergeParsedFiles,
  catalogFlag, componentUsage, boQueueReadiness,
} from "../web/js/hdlLibraryData.js";
import { hdlFor } from "../web/js/hdl.js";

test("parses a single component block", () => {
  const text = "METADATA|PersonName|LegislationCode|NameType|PersonNumber\n"
    + "MERGE|GB|GLOBAL|100023\nMERGE|GB|GLOBAL|100024";
  assert.deepEqual(parseDatFile(text), [
    { component: "PersonName", attributes: ["LegislationCode", "NameType", "PersonNumber"], recordCount: 2 },
  ]);
});

test("parses every component in a whole business object's file", () => {
  // Blank-line separated blocks, the same shape buildBoDat() produces.
  const text = [
    "METADATA|PersonName|LegislationCode|NameType",
    "MERGE|GB|GLOBAL",
    "",
    "METADATA|Assignment|AssignmentNumber|ActionCode",
    "MERGE|100023|HIRE",
    "MERGE|100024|HIRE",
  ].join("\n");
  const entries = parseDatFile(text);
  assert.deepEqual(entries.map((e) => e.component), ["PersonName", "Assignment"]);
  assert.deepEqual(entries[0].attributes, ["LegislationCode", "NameType"]);
  assert.equal(entries[1].recordCount, 2);
});

test("de-duplicates a repeated attribute on one METADATA line", () => {
  const entries = parseDatFile("METADATA|Worker|PersonNumber|PersonNumber|LastName\nMERGE|1|1|A");
  assert.deepEqual(entries[0].attributes, ["PersonNumber", "LastName"]);
});

test("a component with no attributes in its METADATA line is skipped", () => {
  const text = "METADATA|Empty\n\nMETADATA|Worker|PersonNumber\nMERGE|1";
  assert.deepEqual(parseDatFile(text).map((e) => e.component), ["Worker"]);
});

test("a file with no METADATA line at all is rejected", () => {
  assert.throws(() => parseDatFile("just some text\nMERGE|a|b"), DatParseError);
  assert.throws(() => parseDatFile(""), DatParseError);
  assert.throws(() => parseDatFile("   \n\n  "), DatParseError);
});

test("tolerates Windows line endings and blank-line padding", () => {
  const text = "\r\n\r\nMETADATA|Worker|PersonNumber\r\nMERGE|1\r\n\r\n\r\n";
  assert.deepEqual(parseDatFile(text), [{ component: "Worker", attributes: ["PersonNumber"], recordCount: 1 }]);
});

test("mergeParsedFiles tags every entry with the file it came from", () => {
  const results = [
    { fileName: "PersonName.dat", entries: [{ component: "PersonName", attributes: ["A"], recordCount: 1 }] },
    { fileName: "Assignment.dat", entries: [{ component: "Assignment", attributes: ["B"], recordCount: 2 }] },
  ];
  const { entries, errors, overridden } = mergeParsedFiles(results);
  assert.deepEqual(entries.map((e) => [e.component, e.fileName]),
    [["PersonName", "PersonName.dat"], ["Assignment", "Assignment.dat"]]);
  assert.deepEqual(errors, []);
  assert.deepEqual(overridden, []);
});

test("mergeParsedFiles keeps a failed file's error and still merges the rest", () => {
  const results = [
    { fileName: "good.dat", entries: [{ component: "PersonName", attributes: ["A"], recordCount: 1 }] },
    { fileName: "broken.dat", entries: null, error: "No METADATA line found." },
  ];
  const { entries, errors } = mergeParsedFiles(results);
  assert.equal(entries.length, 1);
  assert.deepEqual(errors, [{ fileName: "broken.dat", message: "No METADATA line found." }]);
});

test("mergeParsedFiles lets the later file win when two files name the same component", () => {
  const results = [
    { fileName: "old.dat", entries: [{ component: "Worker", attributes: ["A"], recordCount: 1 }] },
    { fileName: "new.dat", entries: [{ component: "Worker", attributes: ["A", "B"], recordCount: 3 }] },
  ];
  const { entries, overridden } = mergeParsedFiles(results);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], { component: "Worker", attributes: ["A", "B"], recordCount: 3, fileName: "new.dat" });
  assert.deepEqual(overridden, [{ component: "Worker", keptFrom: "new.dat", droppedFrom: "old.dat" }]);
});

test("goldenTemplateFor finds a component's template, or returns null", () => {
  const library = [{ component: "PersonName", attributes: ["A"] }, { component: "Assignment", attributes: ["B"] }];
  assert.equal(goldenTemplateFor(library, "Assignment").attributes[0], "B");
  assert.equal(goldenTemplateFor(library, "Nope"), null);
  assert.equal(goldenTemplateFor([], "PersonName"), null);
  assert.equal(goldenTemplateFor(undefined, "PersonName"), null);
});

// ---- catalogFlag, componentUsage, boQueueReadiness -----------------------

test("catalogFlag defaults true and only an explicit false flips it", () => {
  const status = { "Core HR|Worker|PersonName": { active: false } };
  assert.equal(catalogFlag(status, "active", "Core HR", "Worker", "PersonName"), false);
  assert.equal(catalogFlag(status, "mandatory", "Core HR", "Worker", "PersonName"), true);
  assert.equal(catalogFlag(status, "active", "Core HR", "Worker", "Assignment"), true);
  assert.equal(catalogFlag(undefined, "active", "Core HR"), true);
  assert.equal(catalogFlag({}, "mandatory", "Core HR", "Worker", "X"), true);
});

test("componentUsage finds workspaces and component-scope rules that reference it", () => {
  const store = { data: {
    workspaces: [
      { name: "ACME UAT", structure: { "Core HR": { Worker: ["PersonName", "Assignment"] } } },
      { name: "ACME Prod", structure: { "Core HR": { Worker: ["Assignment"] } } },
      { name: "No HR", structure: { Finance: { Ledger: ["JournalLine"] } } },
    ],
    rules: [
      { name: "Person Number Required", scope: "component", component: "PersonName" },
      { name: "A common rule", scope: "common" },
    ],
  } };
  const used = componentUsage(store, "Core HR", "Worker", "PersonName");
  assert.deepEqual(used.workspaces, ["ACME UAT"]);
  assert.deepEqual(used.rules, ["Person Number Required"]);
  assert.equal(used.inUse, true);

  const unused = componentUsage(store, "Core HR", "Worker", "NationalIdentifier");
  assert.deepEqual(unused, { workspaces: [], rules: [], inUse: false });
});

test("boQueueReadiness only waits on mandatory components", () => {
  // PersonName is mandatory (the default) and validated; ContactInfo is
  // marked optional and left unvalidated — the BO should still be ready.
  const store = { data: { catalogStatus: { "Core HR|Worker|ContactInfo": { mandatory: false } } } };
  hdlFor("PersonName").validated = true;
  hdlFor("ContactInfo").validated = false;
  const r = boQueueReadiness(store, "Core HR", "Worker", ["PersonName", "ContactInfo"]);
  assert.deepEqual(r, { validated: 1, total: 1, ready: true, mandatoryCount: 1, allCount: 2 });
});

test("boQueueReadiness is blocked while a mandatory component is unvalidated", () => {
  const store = { data: { catalogStatus: {} } }; // both mandatory by default
  hdlFor("Assignment").validated = true;
  hdlFor("NationalIdentifier").validated = false;
  const r = boQueueReadiness(store, "Core HR", "Worker", ["Assignment", "NationalIdentifier"]);
  assert.deepEqual(r, { validated: 1, total: 2, ready: false, mandatoryCount: 2, allCount: 2 });
});

test("boQueueReadiness is always ready when nothing in the business object is mandatory", () => {
  const store = { data: { catalogStatus: {
    "Core HR|Worker|A": { mandatory: false },
    "Core HR|Worker|B": { mandatory: false },
  } } };
  const r = boQueueReadiness(store, "Core HR", "Worker", ["A", "B"]);
  assert.deepEqual(r, { validated: 0, total: 0, ready: true, mandatoryCount: 0, allCount: 2 });
});
