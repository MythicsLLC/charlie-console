/* Upload Customer Data (§B4 "Customer Data dialog"): one workbook for a whole
 * business object, with a sheet per component, matched by sheet name.
 *
 * The component each sheet loads is a button, because for a component with
 * descriptive flexfields there is something to say about it that cannot be
 * said anywhere else: which column of the customer's workbook fills each
 * flexfield. Every other attribute is matched by name; a flexfield is named
 * by the instance and the column by the customer, so the two only meet in a
 * mapping (`FlexfieldDialog`). A component with no flexfields has nothing to
 * map, and its button says so by being disabled rather than by being absent
 * - the column reads as one thing either way. */

import { Button, Modal, Pill } from '@charlie/ui';
import { useRef, useState } from 'react';

import { DATE_FORMATS, useUpdateWorkspace, useWorkspaces, type BusinessObject, type Component } from '../../api/core';
import { useJourneyActions, type Journey } from '../../api/journey';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { FlexfieldDialog } from './FlexfieldDialog';
import { stateOf, workbookOf } from './model';

const MAX_MB = 25;

export function CustomerDataModal({
  workspaceId,
  bo,
  components,
  journey,
  admin,
  onClose,
}: {
  workspaceId: number;
  bo: BusinessObject;
  components: Component[];
  journey: Journey | undefined;
  admin: boolean;
  onClose: () => void;
}) {
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  // The component whose flexfields are being mapped, over this dialog.
  const [mapping, setMapping] = useState<Component | null>(null);
  const current = workbookOf(journey, bo.id);

  // How this customer writes dates. Kept on the workspace, because one
  // customer writes one way and the same answer serves every sheet in every
  // workbook they send. Saved as it is chosen: the dialog's own button is
  // for the file, and a second Save beside it would be read as belonging to
  // that.
  const workspaces = useWorkspaces();
  const saveWorkspace = useUpdateWorkspace();
  const saved = workspaces.data?.find((w) => w.id === workspaceId)?.dateFormat ?? '';
  const [picked, setPicked] = useState<string | null>(null);
  const dateFormat = picked ?? saved;
  const save = { isPending: saveWorkspace.isPending };

  function setDateFormat(next: string) {
    setPicked(next);
    quietly(
      run(
        () => saveWorkspace.mutateAsync({ id: workspaceId, dateFormat: next }),
        next
          ? `Dates read as ${next} — the components need transforming again`
          : 'Dates read from each column’s own values again — the components need transforming again',
      ),
    );
  }

  function choose(chosen: File | undefined) {
    setProblem('');
    if (!chosen) return;
    if (!/\.(xlsx|xlsm)$/i.test(chosen.name)) {
      setProblem('Choose an .xlsx workbook (older .xls files need saving as .xlsx first).');
      return;
    }
    if (chosen.size > MAX_MB * 1024 * 1024) {
      setProblem(`That file is larger than ${MAX_MB} MB.`);
      return;
    }
    setFile(chosen);
  }

  function upload() {
    if (!file) return;
    quietly(
      run(
        () => actions.uploadWorkbook.mutateAsync({ boId: bo.id, file }),
        (result) => {
          const matched = components.filter((c) => stateOf(result, c.id)?.sheet).length;
          return `Uploaded ${file.name} → ${matched} of ${plural(components.length, 'component')} in ${bo.name}`;
        },
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload Customer Data — ${bo.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={upload} disabled={!file || actions.uploadWorkbook.isPending}>
            {actions.uploadWorkbook.isPending ? 'Uploading…' : current ? 'Replace workbook' : 'Upload workbook'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        One workbook for all of <b>{bo.name}</b>, with a sheet per component. Sheets are matched to components by name.
      </p>
      {current && !file && (
        <div className="excel-current">
          Replaces <span className="mono">{current.fileName}</span>. Transformed files will need regenerating.
        </div>
      )}
      <div className="excel-strip field-gap">
        <span className="excel-icon" aria-hidden="true">
          🗂
        </span>
        <div>
          <b>Excel workbook</b>
          <div className="dim">{file ? <span className="mono">{file.name}</span> : 'No file selected'}</div>
        </div>
        <input
          ref={input}
          type="file"
          accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="visually-hidden"
          aria-label="Choose the Customer Data workbook"
          onChange={(e) => choose(e.target.files?.[0])}
        />
        <Button size="sm" className="push-right" onClick={() => input.current?.click()}>
          {file ? 'Choose another' : 'Choose file'}
        </Button>
      </div>
      {problem && (
        <p className="signin-error" role="alert">
          {problem}
        </p>
      )}

      {/* Beside the file, because it is about the file: two numbers before a
          year say nothing about which is the month, and 3/4/2024 is the 3rd
          of April to half the world and the 4th of March to the other half.
          Read off the column where the column settles it, and guessed day
          first where it does not - which is how a US workbook loaded with
          every date silently wrong. Said here instead, and converted to
          YYYY/MM/DD on the way into the database like every other date. */}
      <div className="excel-strip field-gap">
        <span className="excel-icon" aria-hidden="true">
          📅
        </span>
        <div className="excel-dates">
          <label htmlFor="cd_date_format">
            <b>Dates in this workbook</b>
          </label>
          <select
            id="cd_date_format"
            value={dateFormat}
            disabled={!admin || save.isPending}
            title={admin ? undefined : 'An administrator sets how this customer writes dates'}
            onChange={(e) => setDateFormat(e.target.value)}
          >
            {DATE_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <span className="field-hint">
            {dateFormat
              ? 'Read as given and written as YYYY/MM/DD. A date in another shape is reported rather than read another way round.'
              : 'Each column is read from its own values, falling back to day first.'}
          </span>
        </div>
      </div>

      <div className="excel-sheets">
        <div className="excel-sheets-head">
          <span>Sheet</span>
          <span>Component</span>
          <span />
        </div>
        {components.map((component) => {
          const state = stateOf(journey, component.id);
          const sheet = state?.sheet;
          const flexfields = state?.flexfields ?? 0;
          return (
            <div className="excel-sheet" key={component.id}>
              <span className="mono">{sheet?.name ?? component.name}</span>
              <Button
                size="sm"
                className="excel-component"
                disabled={!flexfields}
                aria-haspopup={flexfields ? 'dialog' : undefined}
                title={
                  flexfields
                    ? `${plural(flexfields, 'column')} in this sheet that the template does not carry — put them in ${component.name}'s flexfield slots`
                    : `Every column of this sheet is one ${component.name}'s template carries, so there is nothing to map`
                }
                onClick={() => setMapping(component)}
              >
                {component.name}
                {flexfields > 0 && <span className="excel-flex-count">{flexfields}</span>}
              </Button>
              {sheet ? (
                <Pill tone="success" dot>
                  {plural(sheet.rows, 'row')}
                </Pill>
              ) : (
                <Pill>Not yet</Pill>
              )}
            </div>
          );
        })}
      </div>
      <p className="field-hint hint-gap">
        A component whose sheet holds columns the template does not is a button: open it to put those columns in its
        flexfield slots. Customer workbooks contain personal data. They are kept only on the Mythics server, used only
        to prepare this load, and never written to logs.
      </p>
      {mapping && (
        <FlexfieldDialog
          workspaceId={workspaceId}
          componentId={mapping.id}
          component={mapping.name}
          admin={admin}
          onClose={() => setMapping(null)}
        />
      )}
    </Modal>
  );
}
