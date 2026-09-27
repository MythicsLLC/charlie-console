import test from "node:test";
import assert from "node:assert/strict";
import {
  queueBo, queueJobs, isBoQueued, boQueuedAt, clearJobs, removeJobsFor, hdlFor, boValidationProgress,
} from "../web/js/hdl.js";
import { formatStamp, sortRows, latestRowId } from "../web/js/queueView.js";

// The queue is module state, so every test uses its own business-object key.

test("the first job keeps the business object's name, the next ones are numbered", () => {
  const key = "1:Core HR:Worker#names";
  assert.equal(queueBo(key, "Worker", 1000).name, "Worker");
  assert.equal(queueBo(key, "Worker", 2000).name, "Worker_1");
  assert.equal(queueBo(key, "Worker", 3000).name, "Worker_2");
});

test("names are counted per workspace business object, not globally", () => {
  assert.equal(queueBo("1:HR:Org#a", "Organization", 1).name, "Organization");
  assert.equal(queueBo("2:HR:Org#b", "Organization", 2).name, "Organization");
});

test("a cleared job's name is never reused", () => {
  const key = "1:Core HR:Worker#reuse";
  const first = queueBo(key, "Worker", 1);
  const second = queueBo(key, "Worker", 2);
  clearJobs([first.id, second.id]);
  assert.equal(queueBo(key, "Worker", 3).name, "Worker_2");
});

test("every job gets its own id and timestamp", () => {
  const key = "1:Core HR:Worker#ids";
  const a = queueBo(key, "Worker", 5000);
  const b = queueBo(key, "Worker", 6000);
  assert.notEqual(a.id, b.id);
  assert.equal(a.queuedAt, 5000);
  assert.equal(b.queuedAt, 6000);
  assert.equal(a.key, key);
  assert.equal(a.bo, "Worker");
});

test("isBoQueued and boQueuedAt follow the live jobs", () => {
  const key = "1:Core HR:Worker#live";
  assert.equal(isBoQueued(key), false);
  assert.equal(boQueuedAt(key), null);
  const a = queueBo(key, "Worker", 100);
  queueBo(key, "Worker", 300);
  assert.equal(isBoQueued(key), true);
  assert.equal(boQueuedAt(key), 300, "the latest job wins");
  clearJobs([a.id]);
  assert.equal(isBoQueued(key), true);
});

test("clearJobs removes only the named jobs and reports how many", () => {
  const key = "1:Core HR:Worker#clear";
  const a = queueBo(key, "Worker", 1);
  const b = queueBo(key, "Worker", 2);
  assert.equal(clearJobs([a.id, 999999]), 1);
  assert.deepEqual(queueJobs().filter((j) => j.key === key).map((j) => j.id), [b.id]);
  assert.equal(clearJobs([]), 0);
});

test("removeJobsFor empties one business object and leaves others", () => {
  const keep = "1:Core HR:Keep#rm";
  const drop = "1:Core HR:Drop#rm";
  queueBo(keep, "Keep", 1);
  queueBo(drop, "Drop", 1);
  queueBo(drop, "Drop", 2);
  assert.equal(removeJobsFor(drop), 2);
  assert.equal(isBoQueued(drop), false);
  assert.equal(isBoQueued(keep), true);
});

test("queueJobs returns a copy", () => {
  const before = queueJobs().length;
  queueJobs().push({ id: -1 });
  assert.equal(queueJobs().length, before);
});

// ---- BO-wide validation progress ----------------------------------------

test("a business object is ready only once every one of its components is validated", () => {
  const progress = () => boValidationProgress(["BO_A", "BO_B", "BO_C"]);
  assert.deepEqual(progress(), { validated: 0, total: 3, ready: false });
  hdlFor("BO_A").validated = true;
  hdlFor("BO_B").validated = true;
  assert.deepEqual(progress(), { validated: 2, total: 3, ready: false });
  hdlFor("BO_C").validated = true;
  assert.deepEqual(progress(), { validated: 3, total: 3, ready: true });
});

test("an empty business object is never ready", () => {
  assert.deepEqual(boValidationProgress([]), { validated: 0, total: 0, ready: false });
});

// ---- view helpers -------------------------------------------------------

test("formatStamp prints day, month, year and seconds", () => {
  const ms = new Date(2026, 8, 21, 10, 42, 7).getTime();
  assert.equal(formatStamp(ms), "21 Sep 2026, 10:42:07");
  assert.equal(formatStamp(new Date(2026, 0, 5, 3, 4, 5).getTime()), "05 Jan 2026, 03:04:05");
});

const rows = () => [
  { id: "a", addedAt: 100, seq: 1 },
  { id: "b", addedAt: 300, seq: 3 },
  { id: "c", addedAt: 300, seq: 4 },
  { id: "d", addedAt: 200, seq: 2 },
];

test("sortRows puts the newest first by default and breaks ties by sequence", () => {
  assert.deepEqual(sortRows(rows()).map((r) => r.id), ["c", "b", "d", "a"]);
  assert.deepEqual(sortRows(rows(), "asc").map((r) => r.id), ["a", "d", "b", "c"]);
});

test("sortRows does not mutate its input", () => {
  const input = rows();
  sortRows(input);
  assert.deepEqual(input.map((r) => r.id), ["a", "b", "c", "d"]);
});

test("latestRowId is the newest row, or null for an empty queue", () => {
  assert.equal(latestRowId(rows()), "c");
  assert.equal(latestRowId([]), null);
});
