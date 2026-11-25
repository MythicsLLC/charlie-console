/* Phase 2 data: the journey inside a workspace. Types mirror
 * apps/api/charlie/schemas/journey.py. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, withBase } from './client';
import { keys as coreKeys } from './core';
import { uploadKeys } from './uploads';

export interface Sheet {
  name: string;
  rows: number;
  columns: string[];
}

export interface WorkbookInfo {
  businessObjectId: number;
  fileName: string;
  size: number;
  sheets: Sheet[];
  uploadedBy: string;
  uploadedAt: string;
  status: string;
}

/** What a chosen file holds for one component, read before it is uploaded. */
export interface SheetPreview {
  componentId: number;
  /** The sheet its rows would come from, null where the file has no sheet
   *  named after it. */
  sheet: Sheet | null;
  /** How many of that sheet's columns the template does not carry. */
  flexfields: number;
}

/** A file that has been read but not uploaded: what it would land, per
 *  component. Asked as soon as a file is chosen, so the dialog's table is
 *  about the file in the dialog rather than about the one already there. */
export interface WorkbookPreview {
  fileName: string;
  size: number;
  components: SheetPreview[];
  /** Sheets no component of this business object is named after. */
  unmatched: string[];
}

export interface SourceKey {
  key: string;
  value: string;
}

/** What this customer calls the events a worker's history moves on at. The
 *  workspace's, not one component's: one extract is written by one legacy
 *  system, so a rehire is the same word on every tab of it.
 *
 *  Rehire, Global transfer and Change legal employer each open the next work
 *  relationship, and those three are what the dialog asks for
 *  (`OPENING_EVENTS`). A hire opens a person's first, which their first row
 *  is counted as anyway, and an assignment change happens inside the one it
 *  is already in - which is also what every action the dialog was never told
 *  about does. That count is what {Iterator} counts in a source key where
 *  any of these is named (apps/api/charlie/services/actions.py); named for
 *  nothing, {Iterator} stays the row's position in the sheet.
 *
 *  All five are still held and read back: a workspace answered before the
 *  dialog stopped asking for two of them keeps its words. */
export interface ActionCodes {
  hire: string[];
  rehire: string[];
  globalTransfer: string[];
  changeLegalEmployer: string[];
  assignmentChange: string[];
}

/** The five events a history is made of, in the order they are spoken of,
 *  and what each one does to the count. `opens` is the whole of it: three of
 *  them open the next work relationship and move {Iterator} on, and the
 *  other two change nothing about any count. */
export const ACTION_EVENTS: {
  id: keyof ActionCodes;
  label: string;
  does: string;
  eg: string;
  opens: boolean;
}[] = [
  { id: 'hire', label: 'Hire', does: 'opens the first one', eg: 'HIRE, NEW HIRE', opens: false },
  { id: 'rehire', label: 'Rehire', does: 'opens the next one', eg: 'REHIRE', opens: true },
  { id: 'globalTransfer', label: 'Global transfer', does: 'opens the next one', eg: 'GLB_TRANSFER', opens: true },
  {
    id: 'changeLegalEmployer',
    label: 'Change legal employer',
    does: 'opens the next one',
    eg: 'CHANGE_LEGAL_EMPLOYER',
    opens: true,
  },
  {
    id: 'assignmentChange',
    label: 'Assignment change',
    does: 'happens inside one',
    eg: 'ASG_CHANGE, PROMOTION',
    opens: false,
  },
];

/** The ones the dialog asks for: Rehire, Global transfer and Change legal
 *  employer, which are the three that move the count on and so the three
 *  there is anything to answer about.
 *
 *  A hire and an assignment change are not asked. A person's first row
 *  counts as 1 by being the first, whatever its action says, and everything
 *  the dialog is not told happens inside the relationship its row is written
 *  against - so typing either word moved no number, and the only thing it
 *  changed was whether the transform listed that word among the actions it
 *  counted inside one. Words already on file for them are kept and still
 *  shown, because an answer nobody can see is an answer nobody can take
 *  back (`ActionCodesEditor`). */
export const OPENING_EVENTS = ACTION_EVENTS.filter((e) => e.opens);

/** Which column one component holds the action in. Empty is the usual names
 *  - ActionCode and its like - which is what every component means until
 *  somebody chooses. What the count starts again for is never asked: it is
 *  the person number, on every component. */
export interface ActionColumns {
  action: string;
}

export const NO_ACTION_COLUMNS: ActionColumns = { action: '' };

export const NO_ACTION_CODES: ActionCodes = {
  hire: [],
  rehire: [],
  globalTransfer: [],
  changeLegalEmployer: [],
  assignmentChange: [],
};

/** A field's codes, the way the server reads them back
 *  (`services/actions.codes`): commas or newlines separate them, blanks go,
 *  the order typed is kept, and a code typed twice is held once - without
 *  case, so HIRE and hire are not two codes. */
export function codesOf(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(/[,\n]/)) {
    const code = part.trim().replace(/\s+/g, ' ');
    const key = code.toLowerCase();
    if (!code || seen.has(key)) continue;
    seen.add(key);
    out.push(code);
  }
  return out;
}

/** How many codes a component has been told, over every event. */
export const namedCodes = (codes: ActionCodes | undefined): number =>
  ACTION_EVENTS.reduce((n, e) => n + (codes?.[e.id]?.length ?? 0), 0);

export interface ComponentState {
  componentId: number;
  /** Whether it goes into its business object's .dat and error report. */
  included: boolean;
  sheet: Sheet | null;
  /** How many descriptive flexfields this workspace loads for it: what the
   *  Customer Data dialog needs to know before anybody opens a mapping. */
  flexfields: number;
  attributesReviewedBy: string;
  attributesReviewedAt: string | null;
  sourceKeys: SourceKey[];
  actionColumns: ActionColumns;
  transformedAt: string | null;
  transformedBy: string;
  transformedRows: number;
  transformNotes: string[];
  landedRows: number;
  landedAt: string | null;
  landNotes: string[];
  oracleFetchedAt: string | null;
  validatedAt: string | null;
  datReviewedBy: string;
  datReviewedAt: string | null;
  activeRules: number;
}

export interface Journey {
  workspaceId: number;
  /** The workspace's words for the five events: every component counts by
   *  these. */
  actionCodes: ActionCodes;
  workbooks: WorkbookInfo[];
  components: ComponentState[];
}

/** What a flexfield's values are read as. The slot holds text whatever is
 *  chosen; this is what the transform formats by. */
export type FlexType = '' | 'VARCHAR' | 'NUMBER' | 'DATE' | 'TIMESTAMP' | 'TIME' | 'FLAG';

/** One column the customer's workbook has that the template has not, and
 *  what this workspace does with it: a slot to carry it in, or nothing. */
export interface Flexfield {
  column: string;
  slot: string;
  declaredType: FlexType;
}

/** A component's flexfields: the extra columns, and the fifteen slots there
 *  are to carry them in, each with the column it carries now. */
export interface Flexfields {
  sheet: string;
  columns: Flexfield[];
  slots: Record<string, string>;
}

export interface Attribute {
  id: number;
  name: string;
  /* The catalog's type and load decisions, with this workspace's overrides on
   * top. A report never moves these: they are what a validation run stages. */
  dataType: string;
  required: boolean;
  key: boolean;
  included: boolean;
  /* The pod's lookup where it has one, else the catalog's. A few attributes
   * are bound to two, and `lookup` is the first of `lookups`. */
  lookup: string;
  lookups: string[];
  lookupSource: 'component' | 'setup' | 'catalog';
  transformation: string;
  /* What the instance itself says, shown beside the catalog's view. */
  instanceDataType: string;
  instanceDataTypes: string[];
  dataTypeAmbiguous: boolean;
  instanceRequired: boolean | null;
  userKeyNames: string[];
  helperText: string;
  instanceLoadedAt: string | null;
  overridden: boolean;
  /** The staging-table column that holds it, once the first transform has
   *  made the table. */
  column: string;
  /** A descriptive flexfield in a reserved slot, not a catalog attribute. */
  flexfield: boolean;
  /** The column of the customer's workbook that fills it, where that is not
   *  its own name, and what this workspace reads its values as. Both are a
   *  flexfield's: the instance names the segment, the customer names the
   *  column, and nothing but a mapping joins the two. */
  sourceColumn: string;
  declaredType: '' | 'VARCHAR' | 'DATE' | 'NUMBER';
  /** The library's template no longer lists it. Not loaded, and not dropped:
   *  its column still holds whatever was staged in it before the sync. */
  removed: boolean;
}

/** What this workspace's copy of the attributes and the library's template
 *  disagree about. All three empty: there is nothing to sync. */
export interface AttributeDrift {
  added: string[];
  removed: string[];
  retyped: string[];
}

export interface AttributeSync extends AttributeDrift {
  /** Staged rows that stopped counting as a transform. They are still there;
   *  the component has to be transformed again under the shape it now has. */
  staleRows: number;
  attributes: Attribute[];
}

/** What an uploaded transformation file did. `skipped` counts rows left with
 *  nothing to map to, which load unchanged; `mappings` is how many this
 *  component has now. */
export interface TransformationFile {
  fileName: string;
  components: string[];
  stored: number;
  skipped: number;
  duplicates: number;
  mappings: number;
}

export interface LookupValue {
  codeName: string;
  value: string;
  meaning: string;
  enabledFlag: string;
  effectiveDate: string;
}

export interface LookupValues {
  values: LookupValue[];
  /* Every value matching, not the page: one lookup can hold 40 000. */
  total: number;
  page: number;
  pageSize: number;
  lookups: string[];
  podName: string;
  /* Null when the pod has loaded no report — which the popup says
   * differently from a lookup that came back with no values. */
  loadedAt: string | null;
}

export interface TransformResult {
  rows: number;
  headers: string[];
  preview: string[][];
  notes: string[];
}

export interface DatPreview {
  lines: string[];
  totalRecords: number;
  /** Records a rule rejected, which this file does not carry. */
  excluded: number;
  fileName: string;
}

export interface AttachedRule {
  ruleId: number;
  active: boolean;
  addedBy: string;
}

export const journeyKeys = {
  journey: (ws: number) => ['journey', ws] as const,
  attributes: (ws: number, c: number) => ['attributes', ws, c] as const,
  flexfields: (ws: number, c: number) => ['flexfields', ws, c] as const,
  drift: (ws: number, c: number) => ['attribute-drift', ws, c] as const,
  lookupValues: (ws: number, c: number, a: number, code: string, q: string, page: number) =>
    ['lookup-values', ws, c, a, code, q, page] as const,
  rules: (ws: number, c: number) => ['component-rules', ws, c] as const,
  available: (ws: number, c: number) => ['component-rules-available', ws, c] as const,
  dat: (ws: number, c: number) => ['dat', ws, c] as const,
};

const base = (ws: number) => `/api/workspaces/${ws}`;

export const useJourney = (ws: number) =>
  useQuery({ queryKey: journeyKeys.journey(ws), queryFn: () => api<Journey>(`${base(ws)}/journey`) });

export const useAttributes = (ws: number, c: number) =>
  useQuery({
    queryKey: journeyKeys.attributes(ws, c),
    queryFn: () => api<Attribute[]>(`${base(ws)}/components/${c}/attributes`),
  });

/** What this component's sheet holds that its template does not, and where
 *  each of those columns goes. Asked for the component being mapped alone. */
export const useFlexfields = (ws: number, c: number, enabled = true) =>
  useQuery({
    queryKey: journeyKeys.flexfields(ws, c),
    queryFn: () => api<Flexfields>(`${base(ws)}/components/${c}/flexfields`),
    enabled,
  });

/* Whether the library's template has moved since this workspace took its
 * copy. Asked every time the step opens: an analyst should hear that the
 * template changed from the console, not from a load that came back wrong. */
export const useAttributeDrift = (ws: number, c: number) =>
  useQuery({
    queryKey: journeyKeys.drift(ws, c),
    queryFn: () => api<AttributeDrift>(`${base(ws)}/components/${c}/attributes/drift`),
  });

export const LOOKUP_PAGE_SIZE = 25;

/* The values behind an attribute's lookup, searched and paged on the server:
 * one lookup in a real instance holds 40 629 values, so the popup never asks
 * for all of them. `enabled` keeps it from firing until the popup opens. */
export const useLookupValues = (
  ws: number,
  c: number,
  attributeId: number | null,
  codeName: string,
  q: string,
  page: number,
) =>
  useQuery({
    queryKey: journeyKeys.lookupValues(ws, c, attributeId ?? 0, codeName, q, page),
    enabled: attributeId !== null,
    queryFn: () => {
      const search = new URLSearchParams({ page: String(page), pageSize: String(LOOKUP_PAGE_SIZE) });
      if (codeName) search.set('codeName', codeName);
      if (q) search.set('q', q);
      return api<LookupValues>(`${base(ws)}/components/${c}/attributes/${attributeId}/lookup-values?${search}`);
    },
  });

export const useAttachedRules = (ws: number, c: number) =>
  useQuery({
    queryKey: journeyKeys.rules(ws, c),
    queryFn: () => api<AttachedRule[]>(`${base(ws)}/components/${c}/rules`),
  });

export const useAvailableRules = (ws: number, c: number, enabled: boolean) =>
  useQuery({
    queryKey: journeyKeys.available(ws, c),
    queryFn: () => api<number[]>(`${base(ws)}/components/${c}/rules/available`),
    enabled,
  });

export const useDatPreview = (ws: number, c: number, enabled: boolean) =>
  useQuery({
    queryKey: journeyKeys.dat(ws, c),
    queryFn: () => api<DatPreview>(`${base(ws)}/components/${c}/dat`),
    enabled,
    retry: false,
  });

/** Journey mutations: each refreshes the journey and whatever else it touched. */
export function useJourneyActions(ws: number) {
  const client = useQueryClient();
  // Every write here changes what the journey says, and may change what the
  // business object would push - a transform, an included component, a
  // workbook, a flexfield in a slot all move the staged rows the .dat is
  // built from. So both go back together rather than each write guessing.
  const refresh = (...extra: (readonly unknown[])[]) =>
    Promise.all(
      [journeyKeys.journey(ws), ...fileKeys(ws), ...extra].map((queryKey) =>
        client.invalidateQueries({ queryKey: [...queryKey] }),
      ),
    );

  return {
    /* Reading a chosen file without uploading it. Nothing is stored, landed
       or wiped by asking, so there is nothing to invalidate afterwards. */
    previewWorkbook: useMutation({
      mutationFn: ({ boId, file }: { boId: number; file: File }) => {
        const body = new FormData();
        body.append('file', file);
        return api<WorkbookPreview>(`${base(ws)}/business-objects/${boId}/workbook/preview`, {
          method: 'POST',
          body,
        });
      },
    }),
    uploadWorkbook: useMutation({
      mutationFn: ({ boId, file }: { boId: number; file: File }) => {
        const body = new FormData();
        body.append('file', file);
        return api<Journey>(`${base(ws)}/business-objects/${boId}/workbook`, { method: 'POST', body });
      },
      onSuccess: () => refresh(['dat', ws]),
    }),
    uploadTransformations: useMutation({
      mutationFn: ({ componentId, file }: { componentId: number; file: File }) => {
        const body = new FormData();
        body.append('file', file);
        return api<TransformationFile>(`${base(ws)}/components/${componentId}/transformation-file`, {
          method: 'PUT',
          body,
        });
      },
      onSuccess: () => refresh(),
    }),
    progress: useMutation({
      mutationFn: ({
        componentId,
        ...body
      }: {
        componentId: number;
        attributesReviewed?: boolean;
        datReviewed?: boolean;
        sourceKeys?: SourceKey[];
        /* Which column this component holds the action in. Empty is "the
           usual names". */
        actionColumns?: ActionColumns;
      }) => api<Journey>(`${base(ws)}/components/${componentId}/progress`, { method: 'PATCH', body }),
      onSuccess: (_d, v) => refresh(journeyKeys.dat(ws, v.componentId)),
    }),
    /* The customer's words for the five events, for the whole workspace:
       one extract is written by one legacy system, so a hire is the same
       word on every tab of it. Sent whole - every box emptied is "this
       customer has none of them" - and every component that counts by them
       goes back through Transform, which is why the .dat of each goes too. */
    setActionCodes: useMutation({
      mutationFn: (actionCodes: ActionCodes) =>
        api<Journey>(`${base(ws)}/action-codes`, { method: 'PUT', body: actionCodes }),
      onSuccess: () => refresh(['dat', ws]),
    }),
    // Which of a business object's components take part in its output. One
    // call for the whole business object, holding the ones that are in.
    include: useMutation({
      mutationFn: ({ boId, componentIds }: { boId: number; componentIds: number[] }) =>
        api<Journey>(`${base(ws)}/business-objects/${boId}/components`, {
          method: 'PUT',
          body: { componentIds },
        }),
      onSuccess: () => refresh(['dat', ws]),
    }),
    transform: useMutation({
      mutationFn: (componentId: number) =>
        api<TransformResult>(`${base(ws)}/components/${componentId}/transform`, { method: 'POST' }),
      onSuccess: (_d, componentId) => refresh(journeyKeys.dat(ws, componentId)),
    }),
    setAttribute: useMutation({
      mutationFn: ({
        componentId,
        attributeId,
        field,
        value,
      }: {
        componentId: number;
        attributeId: number;
        field: 'required' | 'key' | 'included';
        value: boolean;
      }) =>
        api<Attribute[]>(`${base(ws)}/components/${componentId}/attributes/${attributeId}`, {
          method: 'PATCH',
          body: { field, value },
        }),
      onSuccess: (data, v) => {
        client.setQueryData(journeyKeys.attributes(ws, v.componentId), data);
        return refresh(journeyKeys.available(ws, v.componentId));
      },
    }),
    /* Take the library's template. What it adds comes in with the library's
     * defaults, what it dropped stops being loaded and keeps its column, and
     * everything this workspace decided about the rest is kept. */
    syncAttributes: useMutation({
      mutationFn: ({ componentId }: { componentId: number }) =>
        api<AttributeSync>(`${base(ws)}/components/${componentId}/attributes/sync`, { method: 'POST' }),
      onSuccess: (data, v) => {
        client.setQueryData(journeyKeys.attributes(ws, v.componentId), data.attributes);
        client.setQueryData(journeyKeys.drift(ws, v.componentId), {
          added: [],
          removed: [],
          retyped: [],
        });
        // The shape moved, so what was transformed under the old one no
        // longer stands: the journey has to be read again.
        return refresh(journeyKeys.available(ws, v.componentId));
      },
    }),
    /* Which slot carries each extra column, and what its values mean. Saved
     * whole: a slot carries one column, and which column is in which slot
     * can only be read as a set. */
    setFlexfields: useMutation({
      mutationFn: ({ componentId, columns }: { componentId: number; columns: Flexfield[] }) =>
        api<Flexfields>(`${base(ws)}/components/${componentId}/flexfields`, {
          method: 'PUT',
          body: { columns },
        }),
      onSuccess: (data, v) => {
        client.setQueryData(journeyKeys.flexfields(ws, v.componentId), data);
        // A mapping changes what a transform would write, so what was
        // written under the old one stops counting as one - and the
        // attributes the component loads have changed with it.
        return refresh(journeyKeys.attributes(ws, v.componentId));
      },
    }),
    attachRules: useMutation({
      mutationFn: ({ componentId, ruleIds }: { componentId: number; ruleIds: number[] }) =>
        api<AttachedRule[]>(`${base(ws)}/components/${componentId}/rules`, { method: 'POST', body: { ruleIds } }),
      onSuccess: (_d, v) =>
        refresh(
          journeyKeys.rules(ws, v.componentId),
          journeyKeys.available(ws, v.componentId),
          coreKeys.workspaces,
          coreKeys.rules,
        ),
    }),
    /* One attached rule: whether it runs here.
     *
     * Whether, and nothing else. What a rule compares against - its bind
     * variables - is configured on the rule in the library, where the check
     * is written and approved, and every workspace it runs in reads that one
     * value. An attachment says this component is checked, not what the
     * check is about. */
    toggleRule: useMutation({
      mutationFn: ({ componentId, ruleId, ...body }: { componentId: number; ruleId: number; active?: boolean }) =>
        api<AttachedRule[]>(`${base(ws)}/components/${componentId}/rules/${ruleId}`, {
          method: 'PATCH',
          body,
        }),
      onSuccess: (_d, v) => refresh(journeyKeys.rules(ws, v.componentId)),
    }),
    detachRule: useMutation({
      mutationFn: ({ componentId, ruleId }: { componentId: number; ruleId: number }) =>
        api<void>(`${base(ws)}/components/${componentId}/rules/${ruleId}`, { method: 'DELETE' }),
      onSuccess: (_d, v) =>
        refresh(
          journeyKeys.rules(ws, v.componentId),
          journeyKeys.available(ws, v.componentId),
          coreKeys.workspaces,
          coreKeys.rules,
        ),
    }),
  };
}

/** Download a file the API serves (the browser keeps the session cookie).
 *  A link, not fetch, so it needs the path the app is served under. */
export function downloadUrl(ws: number, path: string): string {
  return withBase(`${base(ws)}${path}`);
}

// ---------------------------------------------- the business-object .dat
export interface DatFile {
  id: number;
  fileName: string;
  size: number;
  sha256: string;
  records: number;
  components: Array<{ id: number; name: string; rows: number; excluded: number }>;
  skipped: Array<{ id: number; name: string; reason: string }>;
  createdBy: string;
  createdAt: string;
  /** A component it was built from was transformed or validated again since. */
  outOfDate: boolean;
  staleComponents: string[];
}

const datKey = (ws: number, bo: number) => ['bo-dat', ws, bo] as const;

/** The queries that say what a business object would push: the file it has,
 *  and whether the server would accept it.
 *
 *  Both are worked out from the staged rows and the validations behind them,
 *  so every write that touches those has to send them back. A gate still
 *  answering "Generate the .dat first" after one was generated leaves Start
 *  upload refusing a file sitting right there - which is what it did, until
 *  the page was reloaded.
 *
 *  Sent back a workspace at a time rather than a business object at a time:
 *  a write to one component rarely knows which file it reached, and these
 *  are two small reads. */
export const fileKeys = (ws: number) => [['bo-dat', ws] as const, uploadKeys.gates(ws)];

/** The newest .dat of a business object; null until one is generated. */
export const useLatestDat = (ws: number, bo: number) =>
  useQuery({
    queryKey: datKey(ws, bo),
    queryFn: () => api<DatFile | null>(`${base(ws)}/business-objects/${bo}/dat`),
  });

export function useGenerateDat(ws: number, bo: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api<DatFile>(`${base(ws)}/business-objects/${bo}/dat`, { method: 'POST' }),
    onSuccess: (dat) => {
      client.setQueryData(datKey(ws, bo), dat);
      // The file now exists, which is the one thing the push gate was
      // waiting for. Without this it went on saying "Generate the .dat
      // first" and Start upload went on refusing, until a reload.
      return Promise.all(
        [uploadKeys.gate(ws, bo), journeyKeys.journey(ws)].map((queryKey) =>
          client.invalidateQueries({ queryKey: [...queryKey] }),
        ),
      );
    },
  });
}
