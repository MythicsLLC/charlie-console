/* One panel per journey step. Each renders the step's content only; the title,
 * status and footer come from Journey.tsx. Content that isn't a table sits
 * in .panel-pad so it lines up with the panel edge. */

import {
  Button,
  Checkbox,
  EmptyNote,
  Loading,
  Modal,
  PanelHeader,
  SheetIcon,
  StatePill,
  Switch,
  TableWrap,
  Tag,
} from '@charlie/ui';
import { useRef, useState } from 'react';

import type { Me } from '../../api/auth';
import { useRules, type BusinessObject, type Component, type Rule } from '../../api/core';
import {
  ACTION_EVENTS,
  downloadUrl,
  namedCodes,
  NO_ACTION_CODES,
  NO_ACTION_COLUMNS,
  useAttachedRules,
  useAttributeDrift,
  useAttributes,
  useAvailableRules,
  useDatPreview,
  useJourney,
  useJourneyActions,
  type Attribute,
  type AttributeDrift,
  type AttributeSync,
  type ComponentState,
  type TransformationFile,
  type TransformResult,
} from '../../api/journey';
import { useComponentRuns, useRunActions, type Run } from '../../api/runs';
import { plural, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { RunModal, RunsTable } from '../runs/RunViews';
import { ActionCodesEditor } from './ActionCodesEditor';
import { LookupDialog } from './LookupDialog';
import { SubStepper } from './TransformSteps';
import { SourceKeysEditor } from './SourceKeysEditor';
import { oracleApplies, type Blocker } from './status';

export interface StepProps {
  workspaceId: number;
  bo: BusinessObject;
  component: Component;
  state: ComponentState | undefined;
  workbookFile: string | null;
  workbookStatus: string;
  me: Me;
  onUpload: () => void;
  goStep: (step: number) => void;
  blockers: Blocker[];
}

/* The two halves of Report mapping, neither of which the Oracle integration
   brought with it. Both are placeholders in the mockup as well, and neither
   has a design yet, so the reason names what is missing rather than a phase
   that has shipped. */
const NO_DELTA_REPORT =
  "Comparing with what the pod already holds has not been built yet. The pod's reference data is on the Report Library page.";
const NO_COLUMN_MAPPING =
  "Mapping a report's columns to attributes has not been built yet. The reports themselves are on the Report Library page.";

// ------------------------------------------------------------ Customer Data
export function CustomerDataStep({
  state,
  workbookFile,
  workbookStatus,
  onUpload,
  workspaceId,
  bo,
  component,
}: StepProps) {
  const sheet = state?.sheet;
  // The rows land on the worker, a tab at a time, so a freshly uploaded
  // workbook has a file but no landing yet. A workbook the worker gave up on
  // says so: without this it would read as loading for ever.
  const failed = workbookStatus === 'Failed';
  const landing = Boolean(workbookFile) && !state?.landedAt && !failed;
  return (
    <div className="panel-pad">
      <div className="excel-strip">
        <span className="excel-icon" aria-hidden="true">
          <SheetIcon size={20} />
        </span>
        <div>
          <b>Customer Data workbook</b>
          <div className="dim">
            {workbookFile ? <span className="mono">{workbookFile}</span> : 'No file uploaded yet'}
          </div>
          {workbookFile && (
            <div className="dim">
              {failed
                ? 'The records could not be loaded. Upload the workbook again.'
                : landing
                  ? 'Loading the records…'
                  : `${plural(state?.landedRows ?? 0, 'record')} loaded`}
            </div>
          )}
        </div>
        <Button size="sm" variant="primary" className="push-right" onClick={onUpload}>
          {workbookFile ? 'Upload again' : 'Choose file'}
        </Button>
      </div>
      {workbookFile && !sheet && (
        <div className="jr-blocked">
          <b>No sheet for {component.name}.</b> The workbook needs a sheet named{' '}
          <span className="mono">{component.name}</span>, spelled exactly that way. Add it and upload again.
        </div>
      )}
      {sheet && (
        <div className="hdl-action-row">
          <span className="step-done-tag">
            ✓ Sheet <span className="mono">{sheet.name}</span> · {plural(sheet.rows, 'row')} ·{' '}
            {plural(sheet.columns.length, 'column')}
          </span>
          <a className="btn btn-sm" href={downloadUrl(workspaceId, `/business-objects/${bo.id}/workbook`)}>
            Download workbook
          </a>
        </div>
      )}
      {(state?.landNotes ?? []).map((note) => (
        <p className="field-hint" key={note}>
          {note}
        </p>
      ))}
      {sheet && sheet.columns.length > 0 && <p className="field-hint">Columns: {sheet.columns.join(', ')}</p>}
    </div>
  );
}

// -------------------------------------------------------------- Attributes
function AttributesTable({
  workspaceId,
  component,
  workspaceName,
  admin,
}: {
  workspaceId: number;
  component: Component;
  workspaceName?: string;
  admin: boolean;
}) {
  const attrs = useAttributes(workspaceId, component.id);
  const drift = useAttributeDrift(workspaceId, component.id);
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(1);
  const [inspect, setInspect] = useState<Attribute | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState<AttributeSync | null>(null);
  const [checking, setChecking] = useState(false);
  const busy = checking || actions.syncAttributes.isPending;

  /* Take the library's template, now. The component's own button, there
   * whether or not the library has moved: syncing a component is something
   * an administrator does when they want to know they are level with the
   * library, not something they wait to be offered by a banner.
   *
   * What would change is asked for again on the click rather than trusted
   * from when the step opened - the library may have moved since - and
   * where there is something to change it is reviewed first. Where there is
   * not, there is nothing to review and nothing to confirm: the sync runs
   * and says it changed nothing, which is the honest answer to "sync this"
   * and the one thing a banner could never say. */
  function sync() {
    quietly(
      run(() => actions.syncAttributes.mutateAsync({ componentId: component.id })).then((result) => {
        setSyncing(false);
        setSynced(result);
      }),
    );
  }

  function askToSync() {
    setChecking(true);
    drift
      .refetch()
      .then(({ data }) => {
        if (data && (data.added.length > 0 || data.removed.length > 0 || data.retyped.length > 0)) {
          setSyncing(true);
          return;
        }
        sync();
      })
      .finally(() => setChecking(false));
  }

  if (!attrs.data) return <Loading>Loading attributes…</Loading>;
  const all = attrs.data;
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;
  const rows = all.slice(start, start + pageSize);

  const toggle = (attr: Attribute, field: 'required' | 'key' | 'included') => (value: boolean) =>
    quietly(
      run(() => actions.setAttribute.mutateAsync({ componentId: component.id, attributeId: attr.id, field, value })),
    );
  const cell = (attr: Attribute, field: 'required' | 'key' | 'included', label: string) =>
    admin && !attr.removed ? (
      <Switch checked={attr[field]} onChange={toggle(attr, field)} label={`${label} ${attr.name}`} />
    ) : (
      <span
        title={
          attr.removed
            ? "The library's template no longer lists this attribute, so it is not loaded"
            : 'Set by an administrator'
        }
      >
        <Switch checked={attr[field]} onChange={() => {}} label={`${label} ${attr.name}`} disabled />
      </span>
    );

  return (
    <>
      <PanelHeader
        title={`${component.name} attributes`}
        intro={plural(all.length, 'attribute')}
        actions={
          /* Shown to everyone and disabled for an analyst, the way the
             switches in the grid are: who may do it is worth saying where
             the thing is, and a button that appears only for administrators
             reads to everybody else as a component that cannot be synced. */
          <Button
            size="sm"
            variant="primary"
            onClick={askToSync}
            disabled={busy || !admin}
            title={
              admin
                ? "Take the library's template for this component"
                : 'Only an administrator can sync a component with the library'
            }
          >
            {busy ? 'Syncing…' : 'Sync HDL template library'}
          </Button>
        }
      />
      {drift.data &&
        (drift.data.added.length > 0 || drift.data.removed.length > 0 || drift.data.retyped.length > 0) && (
          <TemplateMoved component={component.name} drift={drift.data} admin={admin} onSync={() => setSyncing(true)} />
        )}
      {all.length === 0 ? (
        <EmptyNote>
          {component.name} has no attributes yet. An administrator adds them by uploading its golden template in the HDL
          Library.
        </EmptyNote>
      ) : (
        <>
          <TableWrap label={`${component.name} attributes`}>
            <table className="table">
              <thead>
                <tr>
                  <th>Attribute</th>
                  <th>Type</th>
                  <th>Required</th>
                  <th>Key</th>
                  <th>Lookup</th>
                  <th>Include</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((attr) => (
                  <tr key={attr.id}>
                    <td className="mono">
                      <b>{attr.name}</b>
                      {/* Where the staging table puts it. A flexfield sits in
                          a reserved slot, so nothing about its name says
                          which column holds it - which is the one case worth
                          the room it takes. */}
                      {attr.flexfield && attr.column && <span className="dim"> ({attr.column})</span>}
                      {attr.flexfield && <Tag>flexfield</Tag>}
                      {/* The library dropped it and a sync carried that here.
                          The column stays, holding what was staged in it. */}
                      {attr.removed && <Tag>not in the template</Tag>}
                    </td>
                    <td className="dim">{attr.dataType.toLowerCase()}</td>
                    <td>{cell(attr, 'required', 'Required:')}</td>
                    <td>{cell(attr, 'key', 'Key:')}</td>
                    <td>
                      {attr.lookup ? (
                        <button
                          type="button"
                          className="tag tag-btn"
                          title={
                            attr.lookupSource === 'catalog'
                              ? 'From the catalog; this pod has not loaded the lookup report'
                              : `From ${attr.lookupSource === 'setup' ? 'a pod-wide setup' : 'this component'} on the pod`
                          }
                          onClick={() => setInspect(attr)}
                        >
                          {attr.lookup}
                          {/* A few attributes are bound to two lookups. */}
                          {attr.lookups.length > 1 && <span className="dim"> +{attr.lookups.length - 1}</span>}
                        </button>
                      ) : (
                        <span className="dim">–</span>
                      )}
                    </td>
                    <td>{cell(attr, 'included', 'Include:')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <div className="table-foot">
            <div className="page-size">
              Rows per page
              {[10, 25, 50].map((n) => (
                <button
                  type="button"
                  key={n}
                  className={`page-size-opt${pageSize === n ? ' active' : ''}`}
                  aria-pressed={pageSize === n}
                  onClick={() => {
                    setPageSize(n);
                    setPage(1);
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="dim">
              {start + 1}–{Math.min(start + pageSize, all.length)} of {all.length}
              {pages > 1 && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="page-size-opt"
                    disabled={current === 1}
                    onClick={() => setPage(current - 1)}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="page-size-opt"
                    disabled={current === pages}
                    onClick={() => setPage(current + 1)}
                  >
                    ›
                  </button>
                </>
              )}
            </div>
          </div>
        </>
      )}
      <div className="tab-note">
        How {workspaceName ? <b>{workspaceName}</b> : 'this workspace'} loads this component, saved per workspace.
        {admin ? '' : ' Only an administrator can change these.'}
      </div>
      {inspect && (
        <LookupDialog
          workspaceId={workspaceId}
          componentId={component.id}
          attr={inspect}
          onClose={() => setInspect(null)}
        />
      )}
      {syncing && drift.data && (
        <SyncDialog
          component={component.name}
          drift={drift.data}
          busy={actions.syncAttributes.isPending}
          onClose={() => setSyncing(false)}
          onConfirm={sync}
        />
      )}
      {synced && <SyncedNote component={component.name} result={synced} onClose={() => setSynced(null)} />}
    </>
  );
}

/* The library's template has moved and this workspace has not.
 *
 * A workspace takes its own copy of a component's attributes when the
 * component joins it, so replacing a template in the library no longer
 * reshapes workspaces that are already loading against the old one. The
 * trade is that somebody has to be told, which is this. */
function TemplateMoved({
  component,
  drift,
  admin,
  onSync,
}: {
  component: string;
  drift: AttributeDrift;
  admin: boolean;
  onSync: () => void;
}) {
  return (
    <div className="panel-pad">
      <div className="verdict warn">
        <b>The library&apos;s template has changed</b>
        <DriftLines drift={drift} />
        {admin ? (
          <Button size="sm" onClick={onSync}>
            Review and sync
          </Button>
        ) : (
          <span className="dim">An administrator can sync {component} with it.</span>
        )}
      </div>
    </div>
  );
}

/** What the two disagree about, said the same way wherever it is shown. */
function DriftLines({ drift }: { drift: AttributeDrift }) {
  return (
    <ul>
      {drift.added.length > 0 && (
        <li>
          Adds {plural(drift.added.length, 'attribute')}: <span className="mono">{drift.added.join(', ')}</span>
        </li>
      )}
      {drift.removed.length > 0 && (
        <li>
          No longer lists <span className="mono">{drift.removed.join(', ')}</span> — these stop being loaded and keep
          the column holding whatever was staged in it.
        </li>
      )}
      {drift.retyped.length > 0 && (
        <li>
          Types changed: <span className="mono">{drift.retyped.join(', ')}</span>
        </li>
      )}
    </ul>
  );
}

function SyncDialog({
  component,
  drift,
  busy,
  onClose,
  onConfirm,
}: {
  component: string;
  drift: AttributeDrift;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Sync ${component} with the library`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm}>
            {busy ? 'Syncing…' : 'Sync'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">This is everything that would change about how this workspace loads {component}.</p>
      <div className="verdict warn">
        <b>What the template says</b>
        <DriftLines drift={drift} />
      </div>
      <p className="field-hint">
        Every decision this workspace has made about an attribute both of them carry — required, key, include — is kept.
        Rows already staged stay where they are and stop counting as a transform, so {component} goes back through
        Transform before it can be validated again.
      </p>
    </Modal>
  );
}

function SyncedNote({ component, result, onClose }: { component: string; result: AttributeSync; onClose: () => void }) {
  // A sync that found nothing is the usual answer to the button, so it says
  // so in a sentence rather than showing an empty list of changes.
  const changed = result.added.length > 0 || result.removed.length > 0 || result.retyped.length > 0;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${component} is up to date`}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="verdict ok">
        <b>{changed ? 'Synced' : 'Already in step with the library'}</b>
        {changed ? (
          <DriftLines drift={result} />
        ) : (
          <p>
            Nothing changed: this workspace loads {component} exactly as the library&apos;s template says. Everything it
            had staged still counts.
          </p>
        )}
      </div>
      {result.staleRows > 0 && (
        <p className="field-hint">
          {plural(result.staleRows, 'staged row')} no longer count as a transform — they were staged under the shape
          this component had before. Nothing was deleted; transform {component} again to validate it.
        </p>
      )}
    </Modal>
  );
}

/* How this workspace loads the component, and nothing to press.
 *
 * The step used to end in "Looks right", which stamped who had read the
 * grid and when. It gated nothing - not the transform, not the validation,
 * not the .dat - so what it actually did was hold the step on "to do" until
 * somebody clicked past it, and then claim a sign-off that went on standing
 * while the library moved the attributes underneath it. The grid says what
 * the component loads; the switches in it are the decisions, and each one is
 * written down as it is made. */
export function AttributesStep({ workspaceId, component, me }: StepProps) {
  return <AttributesTable workspaceId={workspaceId} component={component} admin={me.role === 'admin'} />;
}

// ---------------------------------------------------------------- Keys
export function KeysStep({ workspaceId, component, state }: StepProps) {
  const attrs = useAttributes(workspaceId, component.id);
  const journey = useJourney(workspaceId);
  const actions = useJourneyActions(workspaceId);
  const [open, setOpen] = useState(false);
  /* The other half of a source key: what the customer calls a hire, which is
     what {Iterator} counts. Its own dialog beside the editor rather than a
     fifth field inside it - the editor fills one attribute at a time, and
     this is one answer about the whole workspace, plus the two columns this
     component reads it in. */
  const [codes, setCodes] = useState(false);
  const mapped = state?.sourceKeys ?? [];
  // The words are the workspace's; the columns are this component's.
  const told = journey.data?.actionCodes ?? NO_ACTION_CODES;
  const columns = state?.actionColumns ?? NO_ACTION_COLUMNS;
  const counting = namedCodes(told);
  const iterated = mapped.some((kv) => kv.value.includes('{Iterator}'));
  /* What this component was told to read them in, where it was told
     anything: the half left automatic is not worth a sentence, and what it
     actually found is in the transform's notes. */
  const read =
    columns.action && columns.countBy
      ? ` Read from ${columns.action} per ${columns.countBy}.`
      : columns.action
        ? ` Read from ${columns.action}.`
        : columns.countBy
          ? ` Counted per ${columns.countBy}.`
          : '';
  return (
    <div className="panel-pad">
      <div className="hdl-action-row">
        <Button variant="primary" onClick={() => setOpen(true)} disabled={!attrs.data}>
          {mapped.length ? 'Edit source keys' : 'Open source keys editor'}
        </Button>
        <Button onClick={() => setCodes(true)} disabled={!attrs.data}>
          {counting ? 'Edit action codes' : 'Set action codes'}
        </Button>
        {mapped.length > 0 && <span className="step-done-tag">✓ {plural(mapped.length, 'attribute')} mapped</span>}
        {counting > 0 && <span className="step-done-tag">✓ {plural(counting, 'action code')}</span>}
      </div>
      {mapped.length > 0 && (
        <div className="src-key-chips stack-gap">
          {mapped.map((kv) => (
            <span className="chip chip-accent" key={kv.key}>
              {`{${kv.key}}`} = {kv.value}
            </span>
          ))}
        </div>
      )}
      {/* What {Iterator} means here, said where the keys are read: with the
          four events named it counts each person's work relationship, and
          without them it is the row's position in the sheet. */}
      {iterated && (
        <p className="field-hint hint-gap">
          {counting
            ? `{Iterator} counts each person's work relationship: ${ACTION_EVENTS.filter((e) => told[e.id].length)
                .map((e) => `${e.label} (${told[e.id].join(', ')})`)
                .join(', ')}.${read}`
            : '{Iterator} is the row’s position in the sheet. Set the action codes to count each person’s work relationship instead.'}
        </p>
      )}
      {mapped.length > 0 && (
        <p className="field-hint hint-gap">Changing source keys clears the transformed file; transform again after.</p>
      )}
      {codes && attrs.data && (
        <ActionCodesEditor
          component={component.name}
          attributes={attrs.data}
          initial={{ codes: told, columns }}
          onClose={() => setCodes(false)}
          /* Two halves of one answer, saved together: the words go to the
             workspace, the columns to this component. Each endpoint leaves
             what it is already holding alone, so the half nobody touched
             costs nothing. */
          onSave={(answer) =>
            Promise.all([
              actions.setActionCodes.mutateAsync(answer.codes),
              actions.progress.mutateAsync({ componentId: component.id, actionColumns: answer.columns }),
            ])
          }
        />
      )}
      {open && attrs.data && (
        <SourceKeysEditor
          component={component.name}
          attributes={attrs.data}
          initial={mapped}
          onClose={() => setOpen(false)}
          // The editor writes each one as it is filled in and says so in its
          // own footer, so there is no toast per key and no promise to hold.
          onSave={(sourceKeys) => actions.progress.mutateAsync({ componentId: component.id, sourceKeys })}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------- Transform
export function TransformStep({ workspaceId, component, state }: StepProps) {
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [result, setResult] = useState<TransformResult | null>(null);
  const [loaded, setLoaded] = useState<TransformationFile | null>(null);
  // Which sub-step's panel is showing. Starts on the transform itself: the
  // two before it are optional and a component needing no mapping skips them.
  const [subStep, setSubStep] = useState(2);
  const picker = useRef<HTMLInputElement>(null);
  const done = !!state?.transformedAt;
  const notes = result?.notes ?? state?.transformNotes ?? [];
  const canRun = !!state?.sheet;
  return (
    <div className="panel-pad">
      <SubStepper
        label={`${component.name} transform steps`}
        at={subStep}
        onPick={setSubStep}
        steps={[
          {
            id: 'template',
            label: 'Download transformation template',
            title: 'Download the transformation template',
            intro: `A row for each ${component.name} attribute. Add a row per legacy value you mean to map.`,
            optional: true,
            action: (
              <a
                className="btn btn-sm"
                href={downloadUrl(workspaceId, `/components/${component.id}/transformation-template`)}
              >
                Download template
              </a>
            ),
          },
          {
            id: 'file',
            label: 'Upload transformation mapping file',
            title: 'Upload the filled transformation file',
            intro: 'What each legacy value becomes. A value you leave blank loads unchanged.',
            optional: true,
            done: !!loaded,
            note: loaded && (
              <>
                <Tag>{loaded.fileName}</Tag> {plural(loaded.mappings, 'mapping')} for {component.name}
                {loaded.skipped > 0 && <span className="dim"> · {loaded.skipped} row(s) left unmapped</span>}
                {loaded.duplicates > 0 && (
                  <span className="dim"> · {loaded.duplicates} duplicate row(s), the last of each won</span>
                )}
              </>
            ),
            action: (
              <>
                <input
                  ref={picker}
                  type="file"
                  className="visually-hidden"
                  accept=".xlsx,.xlsm"
                  aria-label="Transformation file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file)
                      void run(
                        () => actions.uploadTransformations.mutateAsync({ componentId: component.id, file }),
                        (r) => `${plural(r.stored, 'mapping')} loaded`,
                        // Read on the server, sheet by sheet: a mapping file
                        // for a long component is a wait like any other.
                        {
                          key: `maps:${component.id}`,
                          title: `Reading ${file.name}`,
                          detail: `Mappings for ${component.name}`,
                        },
                      ).then((r) => r && setLoaded(r));
                  }}
                />
                <Button
                  size="sm"
                  disabled={actions.uploadTransformations.isPending}
                  onClick={() => picker.current?.click()}
                >
                  {actions.uploadTransformations.isPending ? 'Reading…' : loaded ? 'Upload again' : 'Upload file'}
                </Button>
              </>
            ),
          },
          {
            id: 'transform',
            label: 'Transform Customer data',
            title: 'Transform the customer Excel',
            intro: 'Reshape the file to this component, mapping the values first.',
            done,
            note: done && (
              <span className="step-done-tag">
                ✓ transformed_{component.name}.xlsx · {plural(state?.transformedRows ?? 0, 'row')} by{' '}
                {state?.transformedBy} {relTime(state?.transformedAt)}
              </span>
            ),
            action: (
              <Button
                variant="primary"
                size="sm"
                disabled={actions.transform.isPending}
                blockedReason={canRun ? undefined : `Upload a workbook with a ${component.name} sheet first`}
                onClick={() =>
                  quietly(
                    run(
                      () => actions.transform.mutateAsync(component.id),
                      (r) => `Transformed ${plural(r.rows, 'row')}`,
                      // A workbook of any size is a wait, and the wait is
                      // the same whichever page it is spent on.
                      {
                        key: `transform:${component.id}`,
                        title: `Transforming ${component.name}`,
                        detail: 'Reshaping the customer workbook',
                      },
                    ).then(setResult),
                  )
                }
              >
                {actions.transform.isPending ? 'Transforming…' : done ? 'Transform again' : 'Transform'}
              </Button>
            ),
          },
          {
            id: 'download',
            label: 'Download transformed file',
            title: 'Download the transformed Excel',
            intro: 'What will be written to the .dat for this component.',
            done,
            action: done ? (
              <a className="btn btn-sm" href={downloadUrl(workspaceId, `/components/${component.id}/transformed`)}>
                Download
              </a>
            ) : (
              <Button size="sm" disabled blockedReason="Transform first">
                Download
              </Button>
            ),
          },
        ]}
      />
      {done && notes.length > 0 && (
        <div className="verdict warn">
          <b>Check before validating</b>
          <ul>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {result && result.preview.length > 0 && (
        <TableWrap label="Transformed rows preview">
          <table className="table">
            <thead>
              <tr>
                {result.headers.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.preview.map((row, i) => (
                <tr key={i}>
                  {row.map((v, j) => (
                    <td key={j} className="mono">
                      {v || <span className="dim">–</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}

// ------------------------------------------------------------ Report map
/* Both of this step's facilities fetch something the pod holds: the delta
 * report, which says how this component's rows differ from what is already
 * there, and a BI Publisher report whose columns are mapped onto attributes.
 * They were two steps, which read as one dead end twice over. One step, one
 * row each, and no prominent button: the two are equals and both optional. */
export function ReportMapStep({ component }: StepProps) {
  const delta = oracleApplies(component.name);
  return (
    <div className="panel-pad rm-rows">
      <div className="rm-summary">
        <div className="rm-summary-main">
          <div className="rm-summary-title">No report mapped yet</div>
          <div className="dim">Map {component.name}&apos;s key attributes to a BI Publisher report&apos;s columns.</div>
        </div>
        <Button blockedReason={NO_COLUMN_MAPPING}>Map report columns</Button>
      </div>
      {delta ? (
        <div className="rm-summary">
          <div className="rm-summary-main">
            <div className="rm-summary-title">No delta report fetched</div>
            <div className="dim">Compare {component.name}&apos;s rows with the ones the pod already holds.</div>
          </div>
          <Button blockedReason={NO_DELTA_REPORT}>Fetch delta report</Button>
        </div>
      ) : (
        /* A dead control for something that can never apply here is noise, so
           the sentence stands on its own. Assignment is the only component
           Oracle returns a delta report for. */
        <div className="dim">
          A delta report is only available for Assignment, so there is nothing to compare for {component.name}.
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------- Rules
/* What a rule does to the load, beside its name. The severity says it: an
 * error leaves the records it flags out of the .dat, a warning loads them.
 * Only the pairing that is not what the severity means is worth a tag. */
function RuleEffect({ rule }: { rule: Rule }) {
  return (
    <>
      {rule.severity === 'warning' && <Tag>warning</Tag>}
      {rule.severity === 'warning' && !rule.includeInDat && <Tag>not in .dat</Tag>}
      {rule.severity === 'error' && rule.includeInDat && <Tag>loads anyway</Tag>}
    </>
  );
}

function AddRules({
  workspaceId,
  component,
  rules,
  onClose,
}: {
  workspaceId: number;
  component: Component;
  rules: Rule[];
  onClose: () => void;
}) {
  const available = useAvailableRules(workspaceId, component.id, true);
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [chosen, setChosen] = useState<number[]>([]);
  const list = (available.data ?? []).map((id) => rules.find((r) => r.id === id)).filter(Boolean) as Rule[];
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Add rules to ${component.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!chosen.length || actions.attachRules.isPending}
            onClick={() =>
              quietly(
                run(
                  () => actions.attachRules.mutateAsync({ componentId: component.id, ruleIds: chosen }),
                  `Added ${plural(chosen.length, 'rule')} to ${component.name}`,
                ).then(onClose),
              )
            }
          >
            Add {chosen.length ? plural(chosen.length, 'rule') : 'rules'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">Approved library rules that fit {component.name} and aren&apos;t attached yet.</p>
      {available.isPending ? (
        <Loading />
      ) : list.length ? (
        <div className="row-list picker-list">
          {list.map((rule) => (
            <label className="row-item" key={rule.id}>
              <div className="row-main">
                <Checkbox
                  checked={chosen.includes(rule.id)}
                  onChange={() =>
                    setChosen(chosen.includes(rule.id) ? chosen.filter((id) => id !== rule.id) : [...chosen, rule.id])
                  }
                />
                <div>
                  <div className="row-title">
                    {rule.name} {rule.scope === 'common' && <Tag>common</Tag>}
                    <RuleEffect rule={rule} />
                  </div>
                  <div className="row-meta">{rule.description || 'No description'}</div>
                </div>
              </div>
            </label>
          ))}
        </div>
      ) : (
        <EmptyNote>Every approved rule that fits {component.name} is already attached.</EmptyNote>
      )}
    </Modal>
  );
}

export function RulesStep({ workspaceId, component, me }: StepProps) {
  const attached = useAttachedRules(workspaceId, component.id);
  const rules = useRules();
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [adding, setAdding] = useState(false);
  const [sql, setSql] = useState<Rule | null>(null);
  const admin = me.role === 'admin';
  const byId = new Map((rules.data ?? []).map((r) => [r.id, r]));
  const rows = (attached.data ?? []).flatMap((a) => {
    const rule = byId.get(a.ruleId);
    return rule ? [{ ...a, rule }] : [];
  });
  return (
    <>
      <PanelHeader
        title="Rules"
        intro={`Checks applied to ${component.name} here.`}
        actions={
          admin && (
            <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
              + Add rules
            </Button>
          )
        }
      />
      <div className="row-list">
        {rows.length ? (
          rows.map(({ rule, active }) => (
            <div className={`row-item${active ? '' : ' is-disabled'}`} key={rule.id}>
              <div className="row-main">
                <Checkbox
                  checked={active}
                  disabled={!admin}
                  aria-label={`${active ? 'Turn off' : 'Turn on'} ${rule.name}`}
                  title={admin ? undefined : 'An administrator turns rules on and off'}
                  onChange={() =>
                    quietly(
                      run(() =>
                        actions.toggleRule.mutateAsync({ componentId: component.id, ruleId: rule.id, active: !active }),
                      ),
                    )
                  }
                />
                <div>
                  <div className="row-title">
                    {rule.name} {rule.scope === 'common' && <Tag>common</Tag>}
                    <RuleEffect rule={rule} />
                    {rule.status !== 'approved' && <StatePill label="Pending re-approval" />}
                  </div>
                  <div className="row-meta">
                    {rule.description || 'No description'}
                    {rule.status !== 'approved' &&
                      ' — edited since it was last approved; it will not run here until an administrator approves it again.'}
                    {/* What this rule compares against. One value, held on
                        the rule in the library: the check and the words it
                        looks for were approved together, and this is a
                        reading of them, not somewhere to change them. */}
                    {rule.binds.length > 0 &&
                      ` — ${rule.binds.map((bind) => `{${bind.name}} = ${bind.value || '(empty)'}`).join(', ')}`}
                  </div>
                </div>
              </div>
              <div className="row-actions">
                <Button size="sm" onClick={() => setSql(rule)}>
                  SQL
                </Button>
                {admin && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() =>
                      quietly(
                        run(
                          () => actions.detachRule.mutateAsync({ componentId: component.id, ruleId: rule.id }),
                          `Removed ${rule.name} from ${component.name}`,
                        ),
                      )
                    }
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
          ))
        ) : (
          <EmptyNote
            action={
              admin && (
                <Button variant="primary" onClick={() => setAdding(true)}>
                  + Add rules
                </Button>
              )
            }
          >
            Nothing checks {component.name} here yet.
            {!admin && (
              <>
                <br />
                An administrator attaches rules. You can still validate without them.
              </>
            )}
          </EmptyNote>
        )}
      </div>
      {adding && rules.data && (
        <AddRules workspaceId={workspaceId} component={component} rules={rules.data} onClose={() => setAdding(false)} />
      )}
      {sql && (
        <Modal
          open
          onOpenChange={(open) => !open && setSql(null)}
          title={sql.name}
          foot={
            <Button variant="primary" onClick={() => setSql(null)}>
              Close
            </Button>
          }
        >
          <p className="pick-intro">{sql.description}</p>
          <div className="code-block">
            {sql.scope === 'common' ? `-- generated for ${component.name} from its attributes` : sql.sql}
          </div>
        </Modal>
      )}
    </>
  );
}

// -------------------------------------------------------------- Validate
export function ValidateStep({ blockers, goStep, state, workspaceId, component }: StepProps) {
  const actions = useRunActions(workspaceId);
  const run = useRun();
  const validated = !!state?.validatedAt;
  const [pastRuns, setPastRuns] = useState(false);
  const [open, setOpen] = useState<{ run?: Run; runId?: number } | null>(null);
  // Whether or not the component passed. A validation that failed is the one
  // whose flagged records have to go back to the customer, so it is exactly
  // when its results and its workbook are wanted; asking for the runs only
  // once the component had passed hid both at that moment.
  const runs = useComponentRuns(workspaceId, component.id);
  const lastValidation = runs.data?.find((r) => r.kind === 'validate');
  const flagged = lastValidation && lastValidation.findings > 0;
  const busy = actions.validate.isPending || actions.runRules.isPending;

  // A run records what each rule said at the time, because the .dat is built
  // from what the run decided and not from the library as it stands. So a
  // rule edited since - made an error, or told to keep its records out of
  // the file - does not apply until the component is validated again, and
  // the one thing worse than that is not saying so.
  const attachedHere = useAttachedRules(workspaceId, component.id);
  const library = useRules();
  const ranAt = lastValidation?.finishedAt;
  const changed = ranAt
    ? (attachedHere.data ?? [])
        .filter((a) => a.active)
        .map((a) => library.data?.find((r) => r.id === a.ruleId))
        .filter((r) => r && r.updatedAt > ranAt)
        .map((r) => r?.name ?? '')
    : [];

  if (blockers.length) {
    return (
      <div className="panel-pad">
        <div className="jr-blocked">
          <b>Validate is waiting on:</b>
          <ul>
            {blockers.map((b) => (
              <li key={b.id}>
                <span>
                  <b>{b.label}</b> — {b.reason}
                </span>
                <Button size="sm" onClick={() => goStep(b.step)}>
                  Go to step
                </Button>
              </li>
            ))}
          </ul>
        </div>
        <div className="hdl-action-row">
          <Button variant="primary" blockedReason={`Finish first: ${blockers.map((b) => b.label).join(', ')}`}>
            Validate
          </Button>
        </div>
      </div>
    );
  }

  const start = (kind: 'validate' | 'runRules') =>
    quietly(
      run(
        () => actions[kind].mutateAsync(component.id),
        (r) =>
          r.status === 'Passed'
            ? kind === 'validate'
              ? `Validated ${component.name}: nothing flagged.`
              : `Rules passed for ${component.name}.`
            : `${plural(r.findings, 'finding')} in ${component.name}.`,
        // Every rule runs its own query over the staged records, so a
        // component with a library behind it is not a quick answer. The
        // island carries it as far as the page the person goes to next.
        {
          key: `${kind}:${component.id}`,
          title: `${kind === 'validate' ? 'Validating' : 'Running rules on'} ${component.name}`,
          detail: 'Every check, over the records as they stand',
        },
      ).then((r) => setOpen({ run: r })),
    );

  return (
    <div className="panel-pad">
      <div className="hdl-action-row">
        {validated ? (
          <>
            <Button
              variant="primary"
              disabled={!lastValidation}
              onClick={() => lastValidation && setOpen({ runId: lastValidation.id })}
            >
              ✓ Validated · view results
            </Button>
            <Button disabled={busy} onClick={() => start('validate')}>
              {actions.validate.isPending ? 'Validating…' : 'Validate again'}
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" disabled={busy} onClick={() => start('validate')}>
              {actions.validate.isPending ? 'Validating…' : lastValidation ? 'Validate again' : 'Validate'}
            </Button>
            {/* A validation that did not pass still said something, and what
                it said is the whole reason to come back to this step. */}
            {lastValidation && (
              <Button onClick={() => setOpen({ runId: lastValidation.id })}>
                {plural(lastValidation.findings, 'finding')} · view results
              </Button>
            )}
          </>
        )}
        <Button disabled={busy} onClick={() => start('runRules')}>
          {actions.runRules.isPending ? 'Running…' : 'Run rules'}
        </Button>
        {/* Every record the last validation flagged, with the reason beside
            it: the thing that goes back to the customer for fixing. */}
        {flagged && (
          <a className="btn" href={downloadUrl(workspaceId, `/components/${component.id}/failures`)}>
            ↓ Failed records (.xlsx)
          </a>
        )}
        <Button onClick={() => setPastRuns(true)}>Past runs</Button>
      </div>
      <p className="field-hint hint-gap">
        {validated
          ? `Validated ${relTime(state?.validatedAt)}. Transforming again clears it.`
          : "Validate checks your data against HDL requirements and this component's rules. Run rules runs only the rules."}
        {flagged &&
          ' Failed records (.xlsx) is every record the last validation flagged, with the error and warning reasons beside it — the file that goes back to the customer.'}
      </p>
      {changed.length > 0 && (
        <div className="verdict warn" role="status">
          <b>{changed.length === 1 ? 'A rule has changed' : `${changed.length} rules have changed`}</b>
          {changed.join(', ')} {changed.length === 1 ? 'was' : 'were'} edited after this validation ran, so what the run
          decided is still what counts — including which records stay out of the .dat. Validate again to apply the
          change.
        </div>
      )}

      {pastRuns && (
        <Modal
          open
          size="large"
          onOpenChange={(o) => !o && setPastRuns(false)}
          title={`Past runs — ${component.name}`}
          foot={
            <Button variant="primary" onClick={() => setPastRuns(false)}>
              Close
            </Button>
          }
        >
          <RunsTable
            runs={runs.data ?? []}
            label={`Past runs of ${component.name}`}
            showWorkspace={false}
            showComponent={false}
            empty={runs.isPending ? 'Loading…' : 'No runs yet.'}
            onOpen={(r) => setOpen({ runId: r.id })}
          />
        </Modal>
      )}
      {open && <RunModal {...open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- Review
export function ReviewStep({ workspaceId, component, state, goStep }: StepProps) {
  const transformed = !!state?.transformedAt;
  const preview = useDatPreview(workspaceId, component.id, transformed);
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const reviewed = !!state?.datReviewedAt;
  const confirm = (value: boolean) =>
    quietly(
      run(
        () => actions.progress.mutateAsync({ componentId: component.id, datReviewed: value }),
        value ? '.dat confirmed.' : undefined,
      ),
    );

  if (!transformed) {
    return (
      <div className="panel-pad">
        <div className="jr-blocked">
          <b>Nothing to review yet.</b> The .dat is built from the transformed Customer Data.
          <div className="hint-gap">
            <Button size="sm" onClick={() => goStep(4)}>
              Go to Transform
            </Button>
          </div>
        </div>
      </div>
    );
  }
  const lines = preview.data?.lines ?? [];
  const more = (preview.data?.totalRecords ?? 0) - (lines.length - 1);
  // Records a rule rejected are not in the file, so the count here has to
  // say so: the analyst is confirming what loads.
  const excluded = preview.data?.excluded ?? 0;
  return (
    <div className="panel-pad">
      <div className="code-block" aria-label={`${component.name}.dat preview`}>
        {lines.map((line, i) => {
          const [head, ...rest] = line.split('|');
          return (
            <div key={i}>
              <span className="kw">{head}</span>|{rest.join('|')}
            </div>
          );
        })}
        {more > 0 && <span className="dim2">-- {plural(more, 'more record')}</span>}
        {preview.isPending && <span className="dim2">-- loading…</span>}
      </div>
      {excluded > 0 && (
        <p className="field-hint">
          {plural(excluded, 'record')} left out: the validation rejected them. The rest of the file loads without them,
          and every one of them is on the Failed records workbook with the reason it was rejected.
        </p>
      )}
      <div className="hdl-action-row">
        <a className="btn" href={downloadUrl(workspaceId, `/components/${component.id}/dat/download`)}>
          Download .dat
        </a>
        {reviewed ? (
          <>
            <span className="step-done-tag">
              ✓ Confirmed by {state?.datReviewedBy} {relTime(state?.datReviewedAt)}
            </span>
            <Button size="sm" onClick={() => confirm(false)}>
              Review again
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => confirm(true)}>
            Looks good
          </Button>
        )}
      </div>
    </div>
  );
}
