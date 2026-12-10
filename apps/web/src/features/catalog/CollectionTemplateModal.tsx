/* One business object's data collection template: what is there, how to get
 * it, and - for an administrator - how to change it.
 *
 * The same dialog for everyone, because the file is the same file. What
 * differs is what can be done to it: a consultant comes here to download the
 * current workbook, an administrator to put one there, replace it or take it
 * off. So the download is the top of the dialog and never moves, and the
 * half below it is the administrator's.
 *
 * It wears the file-drop widget the Customer Data dialog wears (`cd-*`,
 * styles/customer-data.css). Handing a file over is the same act in both
 * places and the console should not have two ways of drawing it.
 */

import { AlertIcon, Button, Modal, SheetIcon, UploadIcon } from '@charlie/ui';
import { useRef, useState } from 'react';

import { collectionTemplateUrl, useCollectionTemplateActions, type CollectionObject } from '../../api/collection';
import { fileSize, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';

const MAX_MB = 25;

export function CollectionTemplateModal({
  moduleName,
  bo,
  admin,
  onDelete,
  onClose,
}: {
  moduleName: string;
  bo: CollectionObject;
  admin: boolean;
  /** Deleting is confirmed on the page behind this, not stacked over it. */
  onDelete: () => void;
  onClose: () => void;
}) {
  const { upload } = useCollectionTemplateActions();
  const run = useRun();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  const [over, setOver] = useState(false);
  const current = bo.template;

  function choose(chosen: File | undefined) {
    setProblem('');
    if (!chosen) return;
    if (chosen.size > MAX_MB * 1024 * 1024) {
      setProblem(`That file is larger than ${MAX_MB} MB.`);
      return;
    }
    setFile(chosen);
  }

  function save() {
    if (!file) return;
    quietly(
      run(
        () => upload.mutateAsync({ businessObjectId: bo.id, file }),
        // A replacement under the same name is a new edition of it, and
        // "x replaces x" reads as a bug rather than as an answer.
        !current
          ? `${bo.name}: ${file.name} added`
          : current.fileName === file.name
            ? `${bo.name}: ${file.name} replaced`
            : `${bo.name}: ${file.name} replaces ${current.fileName}`,
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Data collection template — ${bo.name}`}
      description={`The workbook ${bo.name} is collected in`}
      footLeft={
        admin && current ? (
          <Button variant="danger" onClick={onDelete}>
            Delete template
          </Button>
        ) : undefined
      }
      foot={
        <>
          <Button onClick={onClose}>Close</Button>
          {admin && (
            <Button
              variant="primary"
              disabled={upload.isPending}
              blockedReason={
                file || upload.isPending ? undefined : 'Choose a file first — there is nothing to upload yet'
              }
              onClick={save}
            >
              {upload.isPending ? 'Uploading…' : current ? 'Replace template' : 'Upload template'}
            </Button>
          )}
        </>
      }
    >
      {/* The file-drop widget's own column: the gap between the blocks
          and the inset the modal body gives up for it
          (`.modal-body:has(> .cd)`). */}
      <div className="cd">
        <p className="cd-intro">
          One workbook for all of <b>{bo.name}</b> in {moduleName}, with a sheet per component. Send it to the customer
          to fill in; what comes back is the Customer Data upload inside a workspace.
        </p>

        {/* What is there now, and the way to get it. First, and in the same
            place whether or not anything can be done to it. */}
        {current ? (
          <div className="cd-drop has-file">
            <span className="cd-drop-mark" aria-hidden="true">
              <SheetIcon size={22} />
            </span>
            <div className="cd-drop-text">
              <b className="mono">{current.fileName}</b>
              <span>
                {fileSize(current.size)} · added by {current.uploadedBy} {relTime(current.uploadedAt)}
              </span>
            </div>
            {/* A link, not a button: the browser does the fetching, and a
                download needs no CSRF token. */}
            <a
              className="btn btn-primary btn-sm"
              href={collectionTemplateUrl(bo.id)}
              download={current.fileName}
              data-autofocus
            >
              Download
            </a>
          </div>
        ) : (
          <p className="field-hint">
            {admin
              ? 'No template yet. Upload the workbook consultants should send for this business object.'
              : 'No template yet. An administrator adds it, and it appears here.'}
          </p>
        )}

        {admin && (
          <>
            {current && !file && (
              <p className="cd-replacing">
                <AlertIcon size={16} />
                <span>
                  Uploading replaces <span className="mono">{current.fileName}</span>. Anyone who has already downloaded
                  it keeps their copy.
                </span>
              </p>
            )}

            {/* A dashed edge means something can be dropped on it, so something
                can: the browser hands over the same File either way. */}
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
                <b className={file ? 'mono' : undefined}>{file ? file.name : 'Drop the workbook here'}</b>
                <span>
                  {file
                    ? `${fileSize(file.size)} — nothing is kept until you ${current ? 'replace the template' : 'upload it'}`
                    : `or choose one. Any file the customer can fill in, up to ${MAX_MB} MB.`}
                </span>
              </div>
              <input
                ref={picker}
                type="file"
                className="visually-hidden"
                aria-label={`Choose the data collection template for ${bo.name}`}
                onChange={(e) => choose(e.target.files?.[0])}
              />
              <Button
                size="sm"
                {...(current ? {} : { 'data-autofocus': true })}
                onClick={() => picker.current?.click()}
              >
                {file ? 'Choose another' : 'Choose file'}
              </Button>
            </div>

            {problem && (
              <p className="cd-problem" role="alert">
                <AlertIcon size={16} />
                <span>{problem}</span>
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
