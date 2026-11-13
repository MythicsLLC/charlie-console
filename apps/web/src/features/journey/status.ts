/* What is done, what is next, and what blocks Validate, for one component's
 * journey (plan §B4 "Component page"; ported from the mockup's status.js).
 * Pure: reads facts the page gathers from the server, so it's unit tested.
 * Status is always derived from real state; the step being viewed is not. */

export type StepId =
  'customerData' | 'attributes' | 'keys' | 'transform' | 'reportMap' | 'rules' | 'validate' | 'review';

export interface StepDef {
  id: StepId;
  short: string;
  label: string;
  title: string;
  why: string;
  required?: boolean;
}

export const STEPS: StepDef[] = [
  {
    id: 'customerData',
    short: 'Customer Data',
    label: 'Customer Data upload',
    required: true,
    title: 'Upload the Customer Data workbook',
    why: 'One workbook covers the whole business object. Upload it once.',
  },
  {
    id: 'attributes',
    short: 'Attributes',
    label: 'Attributes',
    title: 'Check the attributes',
    why: 'Which columns load, which are required, and which identify a record.',
  },
  {
    id: 'keys',
    short: 'Source keys',
    label: 'Source key mapping',
    required: true,
    title: 'Map your source keys',
    why: 'Link the ID columns in your file to the attributes they fill.',
  },
  {
    id: 'transform',
    short: 'Transform',
    label: 'Transformation Excel',
    required: true,
    title: 'Transform the customer Excel',
    why: 'Reshape your file to fit this component. Required.',
  },
  {
    id: 'reportMap',
    short: 'Report map',
    label: 'Report mapping',
    title: 'Bring in a report from the pod',
    why: "Compare with what Oracle holds, and map a report's columns.",
  },
  {
    id: 'rules',
    short: 'Rules',
    label: 'Rules',
    title: 'Verify the rules',
    why: 'Catch bad records before they reach Oracle. Optional.',
  },
  {
    id: 'validate',
    short: 'Validate',
    label: 'Validate',
    title: 'Validate the data',
    why: 'Run every check, so problems show up here — not in Oracle.',
  },
  {
    id: 'review',
    short: 'Review',
    label: 'Review .dat',
    title: 'Review the .dat file',
    why: 'This is what goes to Oracle. Check it, then confirm.',
  },
];

/* 'skipped' is kept - the stepper draws it as a dash (plan §B4) and the CSS
 * has it - but no step returns it since Oracle data was folded into Report
 * mapping: a component the delta report does not apply to is left with a
 * step that still has its other half to offer. */
export type StepState = 'done' | 'todo' | 'optional' | 'skipped';

export interface Status {
  state: StepState;
  note: string;
}

/** What the status logic needs to know about one component in one workspace. */
export interface Facts {
  component: string;
  workbookFile: string | null;
  sheetRows: number | null;
  sourceKeys: number;
  transformedRows: number | null;
  oracleFetched: boolean;
  reportMapped: number;
  activeRules: number;
  validated: boolean;
  datReviewed: boolean;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The Oracle delta report only exists for Assignment. The rest of the
 *  Report mapping step applies to every component. */
export const oracleApplies = (component: string) => component === 'Assignment';

const BLOCKED_BY: Partial<Record<StepId, string>> = {
  customerData: 'Upload the Customer Data workbook for this business object.',
  keys: 'Map at least one source key.',
  transform: 'Transform the customer Excel. This step is mandatory.',
};

export function stepStatus(id: StepId, f: Facts): Status {
  switch (id) {
    case 'customerData':
      if (!f.workbookFile)
        return { state: 'todo', note: 'Upload the Customer Data workbook for this business object.' };
      return f.sheetRows === null
        ? { state: 'todo', note: `${f.workbookFile} has no sheet named ${f.component}.` }
        : { state: 'done', note: `${f.workbookFile} · ${count(f.sheetRows, 'row')}` };
    case 'attributes':
      // Nothing to do and nothing to confirm: the grid says how this
      // workspace loads the component, and every switch in it is written
      // down as it is thrown (`features/journey/Steps`).
      return { state: 'done', note: 'How this workspace loads it' };
    case 'keys':
      return f.sourceKeys
        ? { state: 'done', note: `${count(f.sourceKeys, 'attribute')} mapped` }
        : { state: 'todo', note: 'Map at least one attribute.' };
    case 'transform':
      return f.transformedRows !== null
        ? { state: 'done', note: `transformed_${f.component}.xlsx · ${count(f.transformedRows, 'row')}` }
        : { state: 'todo', note: 'Transform the customer Excel (mandatory).' };
    case 'reportMap': {
      // Two optional facilities, one step: the pod's delta report and the
      // column mapping. Either one done is the step engaged, and the note
      // names what was done rather than how many of the two.
      const delta = oracleApplies(f.component) && f.oracleFetched;
      const mapped = f.reportMapped > 0 ? `${count(f.reportMapped, 'attribute')} mapped` : '';
      if (delta && mapped) return { state: 'done', note: `Delta report fetched · ${mapped}` };
      if (delta) return { state: 'done', note: 'Delta report fetched' };
      if (mapped) return { state: 'done', note: mapped };
      return {
        state: 'optional',
        note: oracleApplies(f.component)
          ? 'Optional. Fetch a delta report, or map report columns.'
          : 'Optional. Map report columns to attributes.',
      };
    }
    case 'rules':
      return f.activeRules
        ? { state: 'done', note: count(f.activeRules, 'active rule') }
        : { state: 'optional', note: 'No rules attached yet.' };
    case 'validate':
      return f.validated ? { state: 'done', note: 'Validated' } : { state: 'todo', note: 'Run the validation checks.' };
    case 'review':
      return f.datReviewed
        ? { state: 'done', note: 'Confirmed' }
        : { state: 'todo', note: 'Review the file, then confirm.' };
  }
}

export interface Blocker {
  id: StepId;
  step: number;
  label: string;
  reason: string;
}

/** Required steps still open. Empty once validated: nothing is left to block. */
export function validateBlockers(f: Facts): Blocker[] {
  if (f.validated) return [];
  return STEPS.flatMap((step, i) =>
    step.required && stepStatus(step.id, f).state !== 'done'
      ? [{ id: step.id, step: i + 1, label: step.label, reason: BLOCKED_BY[step.id] ?? '' }]
      : [],
  );
}

const finished = (state: StepState) => state === 'done' || state === 'skipped';

export function progress(f: Facts): { done: number; total: number } {
  return { done: STEPS.filter((s) => finished(stepStatus(s.id, f).state)).length, total: STEPS.length };
}

/** 0-based index of the first step that still needs doing, or -1. */
export function firstTodoIndex(f: Facts): number {
  return STEPS.findIndex((s) => stepStatus(s.id, f).state === 'todo');
}

/** The step to open a component on: the first to-do, else the first. */
export function openingStep(f: Facts): number {
  const next = firstTodoIndex(f);
  return next === -1 ? 1 : next + 1;
}

export const isFinished = finished;
