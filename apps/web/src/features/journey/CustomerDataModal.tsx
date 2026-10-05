/* Upload Customer Data (§B4 "Customer Data dialog"): one workbook for a whole
 * business object, with a sheet per component, matched by sheet name. */

import { Button, Modal, Pill } from '@charlie/ui';
import { useRef, useState } from 'react';

import type { BusinessObject, Component } from '../../api/core';
import { useJourneyActions, type Journey } from '../../api/journey';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { stateOf, workbookOf } from './model';

const MAX_MB = 25;

export function CustomerDataModal({
  workspaceId,
  bo,
  components,
  journey,
  onClose,
}: {
  workspaceId: number;
  bo: BusinessObject;
  components: Component[];
  journey: Journey | undefined;
  onClose: () => void;
}) {
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  const current = workbookOf(journey, bo.id);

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
      <div className="excel-sheets">
        <div className="excel-sheets-head">
          <span>Sheet</span>
          <span>Loads</span>
          <span />
        </div>
        {components.map((component) => {
          const sheet = stateOf(journey, component.id)?.sheet;
          return (
            <div className="excel-sheet" key={component.id}>
              <span className="mono">{sheet?.name ?? component.name}</span>
              <span>{component.name}</span>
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
        Customer workbooks contain personal data. They are kept only on the Mythics server, used only to prepare this
        load, and never written to logs.
      </p>
    </Modal>
  );
}
