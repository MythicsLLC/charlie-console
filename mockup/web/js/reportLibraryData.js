// Mock BI Publisher catalog for the Report Library page. A real instance is
// browsed through the BIP catalog web service (CatalogService.getFolderContents)
// and a report's parameters come from its data model
// (ReportService.getReportParameters); here both are canned, so every pod
// shows the same folders.
//
// The library is common to every pod: a report is a catalog path plus how
// it's called, and which instance it runs on comes from wherever it's used —
// the workspace's pod in the journey, or whatever's picked when running it
// from the Report Library page.

export const FORMATS = ["CSV", "XML", "XLSX", "PDF"];
export const PARAM_TYPES = ["Text", "Date", "Number", "List"];
export const COLUMN_TYPES = ["Text", "Date", "Number"];

// How a parameter's value reaches the report on each run.
export const PARAM_SOURCES = {
  fixed: "Fixed value",
  prompt: "Ask at run time",
  sysdate: "Run date (SYSDATE)",
};

export const BIP_SERVICE = "/xmlpserver/services/ExternalReportWSSService";

// What a report is for, named as the customer names it. Configuration
// reports compare loaded data with what the instance holds; the other two
// are the reference data loads are checked against (the same things the
// Pods page loads per pod). One name each: the tabs, the picker and the
// type pill all read it.
export const CATEGORIES = [
  { id: "validation", label: "Configuration",
    blurb: "Compare what you load with what the instance already holds." },
  { id: "lookup", label: "Common Lookup and ValueSets",
    blurb: "Lookup codes and reference values that loaded data is checked against." },
  { id: "mandatory", label: "Mandatory Fields",
    blurb: "Which attributes each HDL component has to supply on the instance." },
];
export const categoryOf = (report) => report.category || "validation";
export const categoryLabel = (id) => (CATEGORIES.find((c) => c.id === id) || CATEGORIES[0]).label;
/** One report's type, e.g. "Configuration": the same name the tabs use. */
export const typeLabel = (report) => categoryLabel(categoryOf(report));

/** A first guess from where the report lives in the BI catalog. */
export function inferCategory(path) {
  if (/\/Lookups\//i.test(path)) return "lookup";
  if (/\/Mandatory[^/]*\//i.test(path)) return "mandatory";
  return "validation";
}

const p = (name, label, type, extra = {}) => ({
  name, label, type, source: "prompt", value: "", required: false, ...extra,
});

// Folders nest by `children`; a report is any node with `params`.
export const CATALOG = [
  { name: "Shared Folders", children: [
    { name: "Custom", children: [
      { name: "Charlie", children: [
        { name: "HDL Validation", children: [
          { name: "Worker Delta Extract.xdo",
            description: "Workers changed since a given date, for delta HDL loads.",
            params: [
              p("P_FROM_DATE", "Changed since", "Date", { required: true, source: "sysdate", value: "SYSDATE-7" }),
              p("P_LEGISLATION", "Legislation code", "List", { options: ["US", "GB", "IN", "AE"], value: "US" }),
              p("P_BUSINESS_UNIT", "Business unit", "Text"),
            ],
            columns: ["PERSON_NUMBER", "LAST_NAME", "FIRST_NAME", "EFFECTIVE_START_DATE", "ACTION_CODE"] },
          { name: "Assignment Reconciliation.xdo",
            description: "Compares loaded assignments with the source file keys.",
            params: [
              p("P_EFFECTIVE_DATE", "As of", "Date", { required: true, source: "sysdate", value: "SYSDATE" }),
              p("P_ASSIGNMENT_STATUS", "Status", "List", { options: ["ACTIVE", "INACTIVE", "ALL"], value: "ACTIVE" }),
            ],
            columns: ["ASSIGNMENT_NUMBER", "PERSON_NUMBER", "SOURCE_SYSTEM_ID", "STATUS", "MATCH"] },
          { name: "Person Name Extract.xdo",
            description: "Person names as the instance holds them, for comparing against a PersonName load.",
            params: [
              p("P_AS_OF_DATE", "As of", "Date", { required: true, source: "sysdate", value: "SYSDATE" }),
              p("P_NAME_TYPE", "Name type", "List", { options: ["GLOBAL", "LOCAL"], value: "GLOBAL" }),
            ],
            columns: ["PERSON_NUMBER", "LEGISLATION_CODE", "NAME_TYPE", "EFFECTIVE_START_DATE",
              "LAST_NAME", "FIRST_NAME", "MIDDLE_NAMES", "KNOWN_AS", "LAST_UPDATE_DATE"] },
          { name: "HDL Load Errors.xdo",
            description: "Errors from a given HDL data set request.",
            params: [
              p("P_REQUEST_ID", "Load request ID", "Number", { required: true }),
              p("P_OBJECT", "Business object", "Text"),
            ],
            columns: ["LINE_NUMBER", "BUSINESS_OBJECT", "SOURCE_SYSTEM_ID", "MESSAGE_TEXT"] },
        ] },
        { name: "Lookups", children: [
          { name: "Lookup Codes Extract.xdo",
            description: "Lookup codes and meanings for a lookup type.",
            params: [
              p("P_LOOKUP_TYPE", "Lookup type", "Text", { required: true }),
              p("P_ENABLED_ONLY", "Enabled only", "List", { options: ["Y", "N"], value: "Y", source: "fixed" }),
            ],
            columns: ["LOOKUP_TYPE", "LOOKUP_CODE", "MEANING", "ENABLED_FLAG"] },
          { name: "Legislative Data Groups.xdo",
            description: "Every legislative data group on the instance.",
            params: [],
            columns: ["LDG_ID", "NAME", "LEGISLATION_CODE", "CURRENCY"] },
          { name: "Lookup Types Extract.xdo",
            description: "Every lookup type an HDL load can reference, with who owns it.",
            params: [
              p("P_MODULE", "Module", "List", { options: ["ALL", "HCM", "PAYROLL", "ABSENCE"], value: "ALL", source: "fixed" }),
            ],
            columns: ["LOOKUP_TYPE", "MEANING", "MODULE_NAME", "CUSTOMIZATION_LEVEL"] },
        ] },
        { name: "Mandatory Fields", children: [
          { name: "Mandatory Fields Extract.xdo",
            description: "The attributes each HDL component must supply on this instance, and when.",
            params: [
              p("P_BUSINESS_OBJECT", "Business object", "Text", { required: true }),
              p("P_COMPONENT", "Component", "Text"),
            ],
            columns: ["BUSINESS_OBJECT", "COMPONENT", "ATTRIBUTE_NAME", "REQUIRED_FLAG", "CONDITION_TEXT"] },
          { name: "Flexfield Segment Requirements.xdo",
            description: "Required descriptive flexfield segments by context.",
            params: [
              p("P_FLEXFIELD_CODE", "Flexfield code", "Text", { required: true }),
            ],
            columns: ["FLEXFIELD_CODE", "CONTEXT_CODE", "SEGMENT_NAME", "REQUIRED_FLAG"] },
        ] },
      ] },
    ] },
    { name: "Human Capital Management", children: [
      { name: "Workforce Management", children: [
        { name: "Person Extract.xdo",
          description: "Seeded person details report.",
          params: [
            p("P_PERSON_NUMBER", "Person number", "Text"),
            p("P_AS_OF_DATE", "As of", "Date", { source: "sysdate", value: "SYSDATE" }),
          ],
          columns: ["PERSON_NUMBER", "DISPLAY_NAME", "DATE_OF_BIRTH", "NATIONAL_IDENTIFIER"] },
      ] },
      { name: "Compensation", children: [
        { name: "Salary Basis Report.xdo",
          description: "Salary bases with their element and frequency.",
          params: [p("P_LDG", "Legislative data group", "Text", { required: true })],
          columns: ["SALARY_BASIS_NAME", "ELEMENT_NAME", "FREQUENCY", "STATUS"] },
      ] },
    ] },
  ] },
];

/** Every report in the catalog, flattened, each with its full catalog path
 *  ("/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo" — BIP paths
 *  start below "Shared Folders"). */
export function catalogReports(nodes = CATALOG, trail = []) {
  return nodes.flatMap((node) => {
    const here = [...trail, node.name];
    if (node.params) {
      return [{ ...node, path: "/" + here.slice(1).join("/") }];
    }
    return catalogReports(node.children || [], here);
  });
}

export const catalogReport = (path) => catalogReports().find((r) => r.path === path) || null;

/** "SYSDATE-7" -> "2026-09-16"; anything else passes through untouched. */
export function resolveValue(param) {
  if (param.source !== "sysdate") return param.value;
  const match = /^SYSDATE\s*([+-]\s*\d+)?$/i.exec((param.value || "SYSDATE").trim());
  const days = match && match[1] ? Number(match[1].replace(/\s/g, "")) : 0;
  const date = new Date(Date.now() + days * 86400000);
  return date.toISOString().slice(0, 10);
}

/** The runReport SOAP body BIP would receive, for the request preview. */
export function soapRequest(report, values) {
  const params = report.params.map((param) => `
        <pub:item>
          <pub:name>${xml(param.name)}</pub:name>
          <pub:values><pub:item>${xml(values[param.name] ?? "")}</pub:item></pub:values>
        </pub:item>`).join("");
  return `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"
               xmlns:pub="http://xmlns.oracle.com/oxp/service/PublicReportService">
  <soap:Body>
    <pub:runReport>
      <pub:reportRequest>
        <pub:reportAbsolutePath>${xml(report.path)}</pub:reportAbsolutePath>
        <pub:attributeFormat>${xml(report.format.toLowerCase())}</pub:attributeFormat>
        <pub:sizeOfDataChunkDownload>-1</pub:sizeOfDataChunkDownload>
        <pub:parameterNameValues>${params || " "}
        </pub:parameterNameValues>
      </pub:reportRequest>
    </pub:runReport>
  </soap:Body>
</soap:Envelope>`;
}

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A catalog column name as a configured column: "EFFECTIVE_START_DATE" ->
 *  { name, label: "Effective start date", type: "Date" }. The type is only a
 *  first guess from the name; it's editable on the Columns tab. */
export function inferColumn(name) {
  const words = name.toLowerCase().split("_").filter(Boolean).join(" ");
  // Most *_ID and *_NUMBER columns are keys held as text (SOURCE_SYSTEM_ID,
  // PERSON_NUMBER), so only a few known numeric names default to Number.
  const type = /DATE/.test(name) ? "Date"
    : /AMOUNT|COUNT|QUANTITY|^LINE_NUMBER$|^(LDG|REQUEST)_ID$/.test(name) ? "Number" : "Text";
  return { name, label: words.charAt(0).toUpperCase() + words.slice(1), type };
}

/** Deterministic fake rows for a run's preview, shaped by the report's columns
 *  ({ name, type } objects). Keyed by column name. */
export function mockRows(columns, count, seed = 1) {
  const names = ["Smith", "Patel", "Garcia", "Chen", "Okafor", "Müller", "Rossi", "Kim"];
  const firsts = ["Ana", "Ravi", "Liam", "Mei", "Chidi", "Lena", "Marco", "Joon"];
  return Array.from({ length: count }, (_, i) => {
    const n = (i + seed * 7) % names.length;
    return Object.fromEntries(columns.map((col) => [col.name,
      col.type === "Date" ? `2026-0${1 + (i % 9)}-1${i % 10}`
        : col.type === "Number" && !/NUMBER|_ID$|ID$/.test(col.name) ? String((i * 17 + seed) % 500)
        : cell(col.name, i, n, names, firsts, seed)]));
  });
}

function cell(col, i, n, names, firsts, seed) {
  if (/NUMBER|_ID$|ID$/.test(col)) return String(100200 + i * 13 + seed);
  if (/LAST|DISPLAY/.test(col)) return names[n];
  if (/FIRST/.test(col)) return firsts[n];
  if (/DATE/.test(col)) return `2026-0${1 + (i % 9)}-1${i % 10}`;
  if (/FLAG|MATCH/.test(col)) return i % 5 === 3 ? "N" : "Y";
  if (/STATUS/.test(col)) return i % 4 === 2 ? "INACTIVE" : "ACTIVE";
  if (/ACTION/.test(col)) return i % 3 ? "CHANGE" : "HIRE";
  if (/MESSAGE/.test(col)) return i % 2 ? "Invalid value for LegislationCode" : "Missing SourceSystemId";
  if (/LEGISLATION/.test(col)) return ["US", "GB", "IN"][i % 3];
  if (/CURRENCY/.test(col)) return ["USD", "GBP", "INR"][i % 3];
  return `${col.split("_")[0]}_${i + 1}`;
}

// ------------------------------------------------------- the library itself
// Module state, shared by the Report Library page and the workspace
// journey's report mapping step. Resets on reload.

export const reports = [];
let nextId = 1;
let seeded = false;

const clone = (x) => JSON.parse(JSON.stringify(x));
export const baseName = (path) => path.split("/").pop().replace(/\.xdo$/i, "");

export function fromCatalog(entry) {
  return {
    id: null,
    name: baseName(entry.path),
    description: entry.description || "",
    path: entry.path,
    category: entry.category || inferCategory(entry.path),
    format: "CSV",
    params: clone(entry.params),
    columns: entry.columns.map(inferColumn),
    runs: [],
  };
}

export const columnNames = (report) => report.columns.map((c) => c.name);

/** Add a new report (no id yet) or replace an existing one by id. */
export function saveReport(report) {
  if (report.id == null) {
    report.id = nextId++;
    reports.push(report);
    return report;
  }
  const at = reports.findIndex((r) => r.id === report.id);
  reports[at] = report;
  return report;
}

export function removeReport(report) {
  const at = reports.indexOf(report);
  if (at !== -1) reports.splice(at, 1);
}

/** Every report in the library, in library order — the same list for every pod. */
export function allReports(store) {
  seedReports(store);
  return reports;
}

// A few reports already configured, so nothing opens empty. Runs once.
export function seedReports(store) {
  if (seeded) return;
  seeded = true;
  // Past runs name the pod they ran on; the reports themselves don't have one.
  const podName = (i) => (store.pods.length ? store.pods[i % store.pods.length].name : "—");
  const now = Date.now();
  const plan = [
    ["/Custom/Charlie/HDL Validation/Worker Delta Extract.xdo", [["Succeeded", 142, 95, 0], ["Succeeded", 138, 1500, 1]]],
    ["/Custom/Charlie/HDL Validation/Assignment Reconciliation.xdo", [["Failed", 0, 40, 0]]],
    ["/Custom/Charlie/HDL Validation/Person Name Extract.xdo", [["Succeeded", 64, 180, 1]]],
    ["/Custom/Charlie/Lookups/Lookup Codes Extract.xdo", [["Succeeded", 312, 300, 0]]],
    ["/Custom/Charlie/Lookups/Lookup Types Extract.xdo", [["Succeeded", 88, 310, 0]]],
    ["/Custom/Charlie/Lookups/Legislative Data Groups.xdo", []],
    ["/Custom/Charlie/Mandatory Fields/Mandatory Fields Extract.xdo", [["Succeeded", 57, 240, 1]]],
    ["/Custom/Charlie/Mandatory Fields/Flexfield Segment Requirements.xdo", []],
  ];
  for (const [path, runs] of plan) {
    const report = fromCatalog(catalogReport(path));
    report.runs = runs.map(([status, rows, minsAgo, pod]) => ({
      at: new Date(now - minsAgo * 60000).toISOString(),
      status, rows, by: "admin", values: {}, pod: podName(pod),
      message: status === "Failed" ? "oracle.xdo.servlet.data.DataException: P_EFFECTIVE_DATE is not a valid date" : "",
    }));
    saveReport(report);
  }
}
