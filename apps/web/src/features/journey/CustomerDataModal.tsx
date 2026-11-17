/* Upload Customer Data (§B4 "Customer Data dialog"): one workbook for a whole
 * business object, with a sheet per component, matched by sheet name.
 *
 * The table under the file is about the file: choose one and every row of it
 * is read back from the server's own reader before anything is kept, so the
 * counts on the screen are the counts this file would land. They used to be
 * the counts the last one landed, which is the one thing nobody opening this
 * dialog wants to know - the numbers that decide whether to replace a
 * workbook were the numbers being replaced.
 *
 * Which makes the ledger the dialog, and everything above it the setup. It is
 * laid out that way: an intro, a drop target, one date question, and then the
 * ledger, which is the only part that scrolls and ends in the line the whole
 * dialog exists to produce - how many components this file answers and how
 * many rows it brings. The setup stays put while the ledger moves, because a
 * number read halfway down a list is worth nothing if the file it belongs to
 * has scrolled off the top.
 *
 * The component each sheet loads is a button, because for a component with
 * descriptive flexfields there is something to say about it that cannot be
 * said anywhere else: which column of the customer's workbook fills each
 * flexfield. Every other attribute is matched by name; a flexfield is named
 * by the instance and the column by the customer, so the two only meet in a
 * mapping (`FlexfieldDialog`). A component with no flexfields has nothing to
 * map, and its button says so by being disabled rather than by being absent
 * - the column reads as one thing either way. It reads as a name either way
 * too: the button draws no border until it is hovered or focused, so twelve
 * components are twelve names, not twelve boxes.
 */

import { AlertIcon, Button, CalendarIcon, Modal, SheetIcon, UploadIcon } from '@charlie/ui';
import { useRef, useState } from 'react';

import {
  DATE_FORMAT_UNSET,
  DATE_FORMATS,
  useUpdateWorkspace,
  useWorkspaces,
  type BusinessObject,
  type Component,
} from '../../api/core';
import { useJourneyActions, type Journey, type WorkbookPreview } from '../../api/journey';
import { errorText, plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { FlexfieldDialog } from './FlexfieldDialog';
import { stateOf, workbookOf } from './model';

const MAX_MB = 25;

/** "4.2 MB", "860 KB" - the size of the thing being handed over. */
function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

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
  // What the chosen file holds, read by the server without keeping any of
  // it. Null until one is chosen, and null again the moment another is.
  const [preview, setPreview] = useState<WorkbookPreview | null>(null);
  // A workbook being dragged over the target, so the target can say it is
  // the thing that will catch it.
  const [over, setOver] = useState(false);
  // The component whose flexfields are being mapped, over this dialog.
  const [mapping, setMapping] = useState<Component | null>(null);
  const current = workbookOf(journey, bo.id);
  const reading = actions.previewWorkbook.isPending;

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
    setPreview(null);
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
    read(chosen);
  }

  /* Read as soon as it is chosen, not on the way out: a file that cannot be
     read is refused by the same reader either way, and learning it here
     costs nothing - no file has been stored, no rows have been taken out,
     and the workbook that is loaded is still loaded. */
  function read(chosen: File) {
    actions.previewWorkbook
      .mutateAsync({ boId: bo.id, file: chosen })
      .then(setPreview)
      .catch((err: unknown) => {
        setPreview(null);
        setProblem(errorText(err));
      });
  }

  /** What this component's sheet holds: the chosen file's, where one has
   *  been read, and otherwise what the loaded workbook landed. */
  function held(componentId: number) {
    if (preview) return preview.components.find((c) => c.componentId === componentId);
    const state = stateOf(journey, componentId);
    return state && { sheet: state.sheet, flexfields: state.flexfields };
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
        // Every sheet is read and every row staged before the server
        // answers. The dialog closes on the way out of here, so without the
        // island the wait would be spent on a page with nothing on it.
        {
          key: `workbook:${bo.id}`,
          title: `Uploading ${file.name}`,
          detail: `Every sheet in ${bo.name}`,
        },
      ).then(onClose),
    );
  }

  /* The ledger, read once: the rows draw from it and so does the line under
     them, so the two can never disagree. */
  const ledger = components.map((component) => ({ component, found: held(component.id) }));
  const matched = ledger.filter((l) => l.found?.sheet).length;
  const totalRows = ledger.reduce((n, l) => n + (l.found?.sheet?.rows ?? 0), 0);
  const busy = actions.uploadWorkbook.isPending;

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload Customer Data — ${bo.name}`}
      /* The tally lives in the footer, beside the button it qualifies. It
         was a line under the last row, which meant it was only on screen
         when the list happened to be short enough - and the arrangement
         that tried to keep it on screen (a scroller nested two flex levels
         down) let the table overflow its own box and print itself over the
         paragraph underneath. The footer never scrolls, so the one number
         that decides whether to press Replace is always beside Replace. */
      footLeft={
        current || preview ? (
          <p className="cd-tally">
            <span>
              {matched} of {plural(ledger.length, 'component')} matched
            </span>
            <span className="cd-tally-sep" aria-hidden="true">
              ·
            </span>
            <span className="cd-tally-rows">{plural(totalRows, 'row')}</span>
          </p>
        ) : undefined
      }
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={upload}
            blockedReason={
              busy || reading || file ? undefined : 'Choose a workbook first — there is nothing to upload yet'
            }
            disabled={reading || busy}
          >
            {busy ? 'Uploading…' : current ? 'Replace workbook' : 'Upload workbook'}
          </Button>
        </>
      }
    >
      <div className="cd">
        <p className="cd-intro">
          One workbook for all of <b>{bo.name}</b>, with a sheet per component. Sheets are matched to components by
          name.
        </p>

        {current && !file && (
          <p className="cd-replacing">
            <AlertIcon size={16} />
            <span>
              Replaces <span className="mono">{current.fileName}</span>. Transformed files will need regenerating.
            </span>
          </p>
        )}

        {/* A dashed edge means something can be dropped on it, so something
            can: the browser hands over the same File either way, and the
            dialog that would not take one was drawing the invitation and
            refusing it. */}
        <div
          className={`cd-drop${over ? ' is-over' : ''}${file ? ' has-file' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            choose(e.dataTransfer.files?.[0]);
          }}
        >
          <span className="cd-drop-mark" aria-hidden="true">
            {file ? <SheetIcon size={22} /> : <UploadIcon size={22} />}
          </span>
          <div className="cd-drop-text">
            <b className={file ? 'mono' : undefined}>{file ? file.name : 'Drop a workbook here'}</b>
            <span>
              {file
                ? `${fileSize(file.size)} — nothing is kept until you ${current ? 'replace the workbook' : 'upload it'}`
                : `or choose one. .xlsx or .xlsm, up to ${MAX_MB} MB.`}
            </span>
          </div>
          <input
            ref={input}
            type="file"
            accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="visually-hidden"
            aria-label="Choose the Customer Data workbook"
            onChange={(e) => choose(e.target.files?.[0])}
          />
          <Button size="sm" data-autofocus onClick={() => input.current?.click()}>
            {file ? 'Choose another' : 'Choose file'}
          </Button>
        </div>

        {problem && (
          <p className="cd-problem" role="alert">
            <AlertIcon size={16} />
            <span>{problem}</span>
          </p>
        )}

        {/* Beside the file, because it is about the file: two numbers before a
            year say nothing about which is the month, and 3/4/2024 is the 3rd
            of April to half the world and the 4th of March to the other half.
            Read off the column where the column settles it, and guessed day
            first where it does not - which is how a US workbook loaded with
            every date silently wrong. Said here instead, and converted to
            YYYY/MM/DD on the way into the database like every other date. */}
        <div className="cd-field">
          <span className="cd-field-mark" aria-hidden="true">
            <CalendarIcon size={18} />
          </span>
          <label htmlFor="cd_date_format">Dates in this workbook</label>
          <select
            id="cd_date_format"
            value={dateFormat}
            disabled={!admin || save.isPending}
            title={admin ? undefined : 'An administrator sets how this customer writes dates'}
            onChange={(e) => setDateFormat(e.target.value)}
          >
            {/* Grouped by which part comes first, because that is the only
                thing the separator cannot tell you - and every separator is
                spelt out within each group, so an analyst looking for the way
                their customer writes a date finds it written that way. */}
            <option value={DATE_FORMAT_UNSET.id}>{DATE_FORMAT_UNSET.label}</option>
            {DATE_FORMATS.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.options.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <p className="cd-field-hint">
            {dateFormat
              ? 'Read exactly as written, separator and all, and written out as YYYY/MM/DD. A date in another shape is reported rather than read another way round.'
              : 'Each column is read from its own values, falling back to day first.'}
          </p>
        </div>

        <div className="cd-ledger">
          <p className="cd-ledger-cap">
            {reading ? (
              <>Reading {file?.name}…</>
            ) : preview ? (
              <>
                What <span className="mono">{preview.fileName}</span> would land. Nothing is loaded until you{' '}
                {current ? 'replace the workbook' : 'upload it'}.
                {preview.unmatched.length > 0 && (
                  <> Sheets no component is named after are left: {preview.unmatched.join(', ')}.</>
                )}
              </>
            ) : current ? (
              <>
                What <span className="mono">{current.fileName}</span> landed.
              </>
            ) : (
              <>No workbook loaded yet.</>
            )}
          </p>

          {/* A real table, so the three columns are announced as columns and
              every count is read with the sheet it belongs to. One scroller
              in this dialog and it is the modal body, so the head sticks to
              the top of that - a row count means nothing without the heading
              that says it is a row count. Nothing here nests a second
              scroller inside the first; that is what overflowed. */}
          <table className="cd-table">
            <thead>
              <tr>
                <th scope="col">Sheet</th>
                <th scope="col">Component</th>
                <th scope="col" className="cd-rows-col">
                  Rows
                </th>
              </tr>
            </thead>
            <tbody>
              {ledger.map(({ component, found }) => {
                const sheet = found?.sheet;
                const flexfields = found?.flexfields ?? 0;
                // The mapping is about the workbook this workspace has
                // loaded, and while a new file is being read it is the one
                // thing on the screen that is not about that file. Said
                // rather than silently stale.
                const mappable = flexfields > 0 && !preview;
                return (
                  <tr className={`excel-sheet${sheet ? '' : ' is-empty'}`} key={component.id}>
                    <td className="mono cd-sheet-name">{sheet?.name ?? component.name}</td>
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="excel-component"
                        disabled={!mappable}
                        aria-haspopup={mappable ? 'dialog' : undefined}
                        title={
                          preview
                            ? `Upload this workbook first — a mapping is about the columns this workspace has loaded`
                            : flexfields
                              ? `${plural(flexfields, 'column')} in this sheet that the template does not carry — put them in ${component.name}'s flexfield slots`
                              : `Every column of this sheet is one ${component.name}'s template carries, so there is nothing to map`
                        }
                        onClick={() => setMapping(component)}
                      >
                        {component.name}
                        {flexfields > 0 && <span className="excel-flex-count">{flexfields}</span>}
                      </Button>
                    </td>
                    <td className={`cd-rows${sheet && preview ? ' is-new' : ''}`}>
                      {sheet ? plural(sheet.rows, 'row') : preview ? 'Not in this file' : 'Not yet'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* The sentence that explained the component buttons has gone: the
            count beside a name says there is something to map, and the
            button's own tooltip says what. What is left is the disclosure,
            which nothing on the screen can show. */}
        <p className="cd-note">
          Customer workbooks contain personal data — kept only on the Mythics server, used only to prepare this load,
          never written to logs.
        </p>
      </div>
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
