// What has been done, what is next, and what blocks Validate, for one
// component's journey. Pure: it reads the per-component HDL state plus a few
// facts the caller gathers, and touches no DOM, so it can be unit tested.

import { hdlFor } from "../../hdl.js";

export const STEPS = [
  { id: "bulkExcel", short: "Customer Data", label: "Customer Data upload", required: true,
    title: "Upload the Customer Data workbook",
    why: "One workbook covers the whole business object. Upload it once." },
  { id: "attributes", short: "Attributes", label: "Attributes",
    title: "Check the attributes",
    why: "Which columns load, which are required, and which identify a record." },
  { id: "keys", short: "Keys", label: "Source key mapping", required: true,
    title: "Map your source keys",
    why: "Link the ID columns in your file to the attributes they fill." },
  { id: "excel", short: "Transform", label: "Transformation Excel", required: true,
    title: "Transform the customer Excel",
    why: "Reshape your file to fit this component. Required." },
  { id: "oracle", short: "Oracle", label: "Oracle data",
    title: "Fetch Oracle data",
    why: "Compare your data with what Oracle already holds." },
  { id: "reportMap", short: "Report map", label: "Report mapping",
    title: "Map report columns to attributes",
    why: "Match a report's columns to this component's attributes." },
  { id: "rules", short: "Rules", label: "Rules",
    title: "Verify the rules",
    why: "Catch bad records before they reach Oracle. Optional." },
  { id: "validate", short: "Validate", label: "Validate",
    title: "Validate the data",
    why: "Run every check, so problems show up here — not in Oracle." },
  { id: "review", short: "Review", label: "Review .dat",
    title: "Review the .dat file",
    why: "This is what goes to Oracle. Check it, then confirm." },
];

const done = (note) => ({ state: "done", note });
const todo = (note) => ({ state: "todo", note });
const optional = (note) => ({ state: "optional", note });
const skipped = (note) => ({ state: "skipped", note });
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

const BLOCKED_BY = {
  bulkExcel: "Upload the Customer Data workbook for this business object.",
  keys: "Map at least one source key.",
  excel: "Transform the customer Excel. This step is mandatory.",
};

export function stepStatus(id, facts) {
  const s = hdlFor(facts.component);
  switch (id) {
    case "bulkExcel":
      return s.sourceFile
        ? done(s.sourceFile)
        : todo("Upload the Customer Data workbook for this business object.");
    case "keys":
      return s.sourceKeyValues.length
        ? done(`${count(s.sourceKeyValues.length, "attribute")} mapped`)
        : todo("Map at least one attribute.");
    case "attributes":
      return s.attributesReviewed ? done("Reviewed") : todo("Check the attributes, then confirm.");
    case "rules":
      return facts.activeRules
        ? done(count(facts.activeRules, "active rule"))
        : optional("No rules attached yet.");
    case "excel":
      return s.excelTransformed
        ? done(`transformed_${facts.component}.xlsx`)
        : todo("Transform the customer Excel (mandatory).");
    case "oracle":
      if (facts.component !== "Assignment") return skipped(`Not needed for ${facts.component}.`);
      return s.oracleFetched ? done("Delta report fetched") : optional("Optional. Fetch a delta report.");
    case "reportMap": {
      const mapping = s.reportMapping;
      return mapping && mapping.edges.length
        ? done(`${count(mapping.edges.length, "attribute")} mapped from ${mapping.reportName}`)
        : optional("Optional. Map report columns to attributes.");
    }
    case "validate":
      return s.validated ? done("Validated") : todo("Run the validation checks.");
    case "review":
      return s.datReviewed ? done("Confirmed") : todo("Review the file, then confirm.");
    default:
      throw new Error(`Unknown journey step: ${id}`);
  }
}

/** Required steps still open. Empty once validated: nothing is left to block. */
export function validateBlockers(facts) {
  if (hdlFor(facts.component).validated) return [];
  return STEPS
    .filter((step) => step.required && stepStatus(step.id, facts).state !== "done")
    .map((step) => ({
      id: step.id,
      step: STEPS.indexOf(step) + 1,
      label: step.label,
      reason: BLOCKED_BY[step.id],
    }));
}

export function progress(facts) {
  const finished = STEPS.filter((step) => {
    const { state } = stepStatus(step.id, facts);
    return state === "done" || state === "skipped";
  }).length;
  return { done: finished, total: STEPS.length };
}

/** 0-based index of the first step that still needs doing, or -1. */
export function firstTodoIndex(facts) {
  return STEPS.findIndex((step) => stepStatus(step.id, facts).state === "todo");
}

/** Gather the facts `stepStatus` needs from the live store. */
export function factsFor(store, workspace, module, bo, component) {
  const active = store
    .appliedRules(workspace.id, component)
    .filter((a) => a.isActive && a.rule.status === "approved");
  return {
    component,
    activeRules: active.length,
  };
}
