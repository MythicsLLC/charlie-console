/* Step 4's four sub-steps: get a sheet of the values this component holds,
 * say what each becomes, transform, and take the result away.
 *
 * Sub-steps 1 and 2 are optional. A component whose values need no mapping
 * goes straight to 3, which is what the step did before this existed. */

import { Button, Tag } from '@charlie/ui';
import { useRef, useState, type ReactNode } from 'react';

import { downloadUrl, type TransformationFile } from '../../api/journey';

export function SubStep({
  index,
  title,
  intro,
  done,
  optional,
  action,
  note,
}: {
  index: number;
  title: string;
  intro: ReactNode;
  done?: boolean;
  optional?: boolean;
  action: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className={`sub-step${done ? ' is-done' : ''}`}>
      <span className="sub-step-dot" aria-hidden="true">
        {done ? '✓' : index}
      </span>
      <div className="sub-step-body">
        <div className="sub-step-head">
          <b>{title}</b>
          {optional && <span className="dim"> · optional</span>}
        </div>
        <div className="dim">{intro}</div>
        {note && <div className="sub-step-note">{note}</div>}
      </div>
      <div className="sub-step-action">{action}</div>
    </div>
  );
}

/** Sub-steps 1 and 2: the template, and the filled file that comes back. */
export function MappingSubSteps({
  workspaceId,
  componentId,
  componentName,
  canMap,
  onUpload,
  uploading,
}: {
  workspaceId: number;
  componentId: number;
  componentName: string;
  canMap: boolean;
  onUpload: (file: File) => Promise<TransformationFile | undefined>;
  uploading: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<TransformationFile | null>(null);
  const blocked = canMap ? undefined : `Upload a workbook with a ${componentName} sheet first`;

  return (
    <>
      <SubStep
        index={1}
        title="Download the transformation template"
        intro={`Every value ${componentName} holds, ready for what each should become.`}
        optional
        action={
          canMap ? (
            <a
              className="btn btn-sm"
              href={downloadUrl(workspaceId, `/components/${componentId}/transformation-template`)}
            >
              Download template
            </a>
          ) : (
            <Button size="sm" disabled blockedReason={blocked}>
              Download template
            </Button>
          )
        }
      />
      <SubStep
        index={2}
        title="Upload the filled transformation file"
        intro="What each legacy value becomes. A value you leave blank loads unchanged."
        optional
        done={!!loaded}
        note={
          loaded && (
            <>
              <Tag>{loaded.fileName}</Tag> {loaded.mappings} mapping
              {loaded.mappings === 1 ? '' : 's'} for {componentName}
              {loaded.skipped > 0 && <span className="dim"> · {loaded.skipped} row(s) left unmapped</span>}
              {loaded.duplicates > 0 && (
                <span className="dim"> · {loaded.duplicates} duplicate row(s), the last of each won</span>
              )}
            </>
          )
        }
        action={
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
                if (file) void onUpload(file).then((r) => r && setLoaded(r));
              }}
            />
            <Button size="sm" disabled={uploading} blockedReason={blocked} onClick={() => picker.current?.click()}>
              {uploading ? 'Reading…' : loaded ? 'Upload again' : 'Upload file'}
            </Button>
          </>
        }
      />
    </>
  );
}
