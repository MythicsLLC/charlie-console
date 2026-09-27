import test from "node:test";
import assert from "node:assert/strict";
import { autoMatch } from "../web/js/views/journey/reportMapFlow.js";

const attrs = (...names) => names.map((name) => ({ name, type: "VARCHAR" }));

test("auto-map pairs names that match once case and underscores are ignored", () => {
  const found = autoMatch(
    ["PERSON_NUMBER", "SOURCE_SYSTEM_ID", "ACTION_CODE"],
    attrs("SourceSystemId", "PersonNumber", "LegislationCode"),
    [],
  );
  assert.deepEqual(found, [
    { source: "SOURCE_SYSTEM_ID", target: "SourceSystemId" },
    { source: "PERSON_NUMBER", target: "PersonNumber" },
  ]);
});

test("auto-map falls back to one name containing the other, but not for short names", () => {
  assert.deepEqual(autoMatch(["ASSIGNMENT_NUMBER"], attrs("AssignmentNumberOverride"), []),
    [{ source: "ASSIGNMENT_NUMBER", target: "AssignmentNumberOverride" }]);
  assert.deepEqual(autoMatch(["ID"], attrs("PersonId"), []), []);
});

test("auto-map leaves attributes that are already mapped alone", () => {
  const existing = [{ source: "LAST_NAME", target: "PersonNumber" }];
  assert.deepEqual(autoMatch(["PERSON_NUMBER"], attrs("PersonNumber"), existing), []);
});

test("auto-map won't guess a column that already feeds an exact match", () => {
  assert.deepEqual(autoMatch(["LAST_NAME"], attrs("PreviousLastName", "LastName"), []),
    [{ source: "LAST_NAME", target: "LastName" }]);
  assert.deepEqual(autoMatch(["LAST_NAME"], attrs("PreviousLastName"), [{ source: "LAST_NAME", target: "X" }]), []);
});

import { typeClash } from "../web/js/views/journey/reportMapFlow.js";
import { inferColumn } from "../web/js/reportLibraryData.js";

test("a type clash comes from the column's configured type, not its name", () => {
  const date = { type: "DATE" };
  const text = { type: "VARCHAR" };
  const num = { type: "NUMBER" };
  assert.equal(typeClash({ name: "HIRED_ON", type: "Date" }, date), false);
  assert.equal(typeClash({ name: "HIRED_ON", type: "Text" }, date), true);
  assert.equal(typeClash({ name: "LAST_UPDATE_DATE", type: "Date" }, text), true);
  assert.equal(typeClash({ name: "PERSON_NUMBER", type: "Text" }, text), false);
  assert.equal(typeClash({ name: "AMOUNT", type: "Text" }, num), true);
  assert.equal(typeClash({ name: "AMOUNT", type: "Number" }, num), false);
});

test("a fetched column gets a readable label and a first-guess type", () => {
  assert.deepEqual(inferColumn("EFFECTIVE_START_DATE"), { name: "EFFECTIVE_START_DATE", label: "Effective start date", type: "Date" });
  assert.deepEqual(inferColumn("PERSON_NUMBER"), { name: "PERSON_NUMBER", label: "Person number", type: "Text" });
  assert.equal(inferColumn("LDG_ID").type, "Number");
});

test("key-like _ID columns default to text", () => {
  assert.equal(inferColumn("SOURCE_SYSTEM_ID").type, "Text");
  assert.equal(inferColumn("LINE_NUMBER").type, "Number");
});

test("auto-map also matches a configured column's display label", () => {
  const cols = [
    { name: "WORKER_SUFFIX", label: "Suffix", type: "Text" },
    { name: "PER_NUM", label: "Person number", type: "Text" },
  ];
  assert.deepEqual(autoMatch(cols, attrs("Suffix", "PersonNumber"), []), [
    { source: "WORKER_SUFFIX", target: "Suffix" },
    { source: "PER_NUM", target: "PersonNumber" },
  ]);
});

test("a column-name match wins over a label match for the same attribute", () => {
  const cols = [
    { name: "ALIAS", label: "Known as", type: "Text" },
    { name: "KNOWN_AS", label: "Preferred name", type: "Text" },
  ];
  assert.deepEqual(autoMatch(cols, attrs("KnownAs"), []), [{ source: "KNOWN_AS", target: "KnownAs" }]);
});
