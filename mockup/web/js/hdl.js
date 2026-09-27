// Per-component HDL load state, shared by the workspace detail view and the
// cloud-upload queue. UI-only: nothing here is persisted server-side, so it
// resets on reload the same way validation results do.

const byComponent = new Map();

export function hdlFor(component) {
  if (!byComponent.has(component)) {
    byComponent.set(component, {
      step: 1,
      excelTransformed: false,
      sourceFile: null,
      sourceKeyValues: [],
      oracleFetched: false,
      validated: false,
      validatedAt: null,
      lastValidation: null,
      datFileName: null,
      datUploadedAt: null,
      attributesReviewed: false,
      datReviewed: false,
      stepInit: false,
      // Report mapping step: what's on the canvas (reportMapDraft) and what
      // was last saved (reportMapping), each { reportId, reportName, edges }.
      reportMapDraft: null,
      reportMapping: null,
    });
  }
  return byComponent.get(component);
}

/** Ready to push to the cloud once it has either passed the full validation
 *  walkthrough or had a .dat attached directly from the workspace tree. */
export function isDatReady(component) {
  const state = hdlFor(component);
  return state.validated || !!state.datFileName;
}

/** When a component became ready, whichever route it took there. */
export function datReadyAt(component) {
  const state = hdlFor(component);
  return Math.max(state.validatedAt || 0, state.datUploadedAt || 0) || null;
}

export function markDatUploaded(component, fileName) {
  const state = hdlFor(component);
  state.datFileName = fileName;
  state.datUploadedAt = Date.now();
}

/** Whether a business object is ready to queue as one DAT file: a real Oracle HDL .dat
 *  bundles every one of the BO's components into one file, so it is only
 *  ready once every component under it has passed Validate — not just the
 *  one currently open. This is stricter than isDatReady, which also accepts
 *  a directly-attached .dat; that fast path is deliberate elsewhere and is
 *  left alone, but "Queue for cloud upload" builds the bundle from scratch
 *  and needs the real validated data. */
export function boValidationProgress(components) {
  const validated = components.filter((c) => hdlFor(c).validated).length;
  return { validated, total: components.length, ready: components.length > 0 && validated === components.length };
}

// The cloud-upload queue works at business-object granularity — a real HDL
// .dat is a business-object file, not a per-component one — and a business
// object only means something within a specific workspace's pod, so every
// key here is workspace-scoped even though component readiness above isn't.
export function boKey(workspaceId, module, bo) {
  return `${workspaceId}:${module}:${bo}`;
}

// The queue is a list of jobs. Queueing the same business object again adds
// another job rather than toggling the first one off, and each job carries its
// own name and timestamp. The first job for a business object is named for it
// ("Worker"), the next "Worker_1", then "Worker_2". Counts are kept apart from
// the live list so a cleared job's name is never handed out again.
const jobs = [];
const jobCounts = new Map();
let jobSeq = 0;

/** Add a job for a business object. `now` is only for tests. */
/** `components`, when given, is the exact set this job bundles (from the
 *  "Create DAT file" dialog); without it the job covers the whole
 *  business object, as before. */
export function queueBo(key, bo, now = Date.now(), components = null) {
  const n = jobCounts.get(key) || 0;
  jobCounts.set(key, n + 1);
  const job = { id: ++jobSeq, key, bo, name: n === 0 ? bo : `${bo}_${n}`, queuedAt: now,
    components: components ? [...components] : null };
  jobs.push(job);
  return job;
}

/** Live jobs, oldest first. A copy, so callers cannot edit the queue. */
export function queueJobs() {
  return jobs.slice();
}

export function isBoQueued(key) {
  return jobs.some((job) => job.key === key);
}

/** When the newest job for a business object was queued, or null. */
export function boQueuedAt(key) {
  let latest = null;
  for (const job of jobs) {
    if (job.key === key && (latest === null || job.queuedAt > latest)) latest = job.queuedAt;
  }
  return latest;
}

/** Remove jobs by id. Returns how many were removed. */
export function clearJobs(ids) {
  const drop = new Set(ids);
  let removed = 0;
  for (let i = jobs.length - 1; i >= 0; i--) {
    if (drop.has(jobs[i].id)) {
      jobs.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

/** Remove every job for one business object. Returns how many were removed. */
export function removeJobsFor(key) {
  return clearJobs(jobs.filter((job) => job.key === key).map((job) => job.id));
}

/** A stable "random" number so the same input always resolves the same way,
 *  matching how a run's findings come from a hash rather than a real query. */
export function hashCount(text, spread, base) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return base + (hash % spread);
}

export function sampleValue(attr, index) {
  if (attr.type === "DATE") return index === 0 ? "2024-01-15" : "2024-02-01";
  if (attr.type === "NUMBER") return index === 0 ? "1200.00" : "985.50";
  if (/Number$/.test(attr.name)) return index === 0 ? "100023" : "100024";
  if (attr.name === "LastName") return index === 0 ? "Whitfield" : "Ndiaye";
  if (attr.name === "FirstName") return index === 0 ? "Marta" : "Ibrahim";
  if (attr.name === "LegislationCode") return "GB";
  if (attr.name === "NameType") return "GLOBAL";
  return index === 0 ? "SAMPLE_A" : "SAMPLE_B";
}

/** The same METADATA/MERGE text the Payload tab renders, as plain text
 *  rather than markup — this is the actual .dat content for one component.
 *  `workspace` pins which workspace's attribute overrides apply; omit it to
 *  fall back to whichever workspace is currently open. */
export function buildComponentDat(store, component, workspace) {
  const attrs = store.attributesFor(component, workspace).filter((a) => a.included);
  const rows = [0, 1].map((i) => `MERGE|${attrs.map((a) => sampleValue(a, i)).join("|")}`);
  return [`METADATA|${component}|${attrs.map((a) => a.name).join("|")}`, ...rows].join("\n");
}

/** A real Oracle HDL business-object file bundles every child component's
 *  blocks together, so downloading at the business-object level concatenates
 *  each component's .dat text with a blank line between blocks. */
export function buildBoDat(store, components, workspace) {
  return components.map((component) => buildComponentDat(store, component, workspace)).join("\n\n");
}

export function downloadDat(fileName, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
