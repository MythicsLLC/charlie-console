/* Pushes in a table (Audit, the customer dashboard); a row opens its status. */

import { StatePill, TableWrap } from '@charlie/ui';

import type { Upload } from '../../api/uploads';
import { relTime } from '../../lib/format';
import { duration, resultLine } from '../journey/pushText';

export function UploadsTable({
  uploads,
  label,
  onOpen,
  showWorkspace = true,
}: {
  uploads: Upload[];
  label: string;
  onOpen: (id: number) => void;
  showWorkspace?: boolean;
}) {
  return (
    <TableWrap label={label}>
      <table className="table">
        <thead>
          <tr>
            <th>Upload</th>
            <th>File</th>
            <th>Pod</th>
            {showWorkspace && <th>Workspace</th>}
            <th>Status</th>
            <th>Result</th>
            <th>Pushed by</th>
            <th>When</th>
          </tr>
        </thead>
        <tbody>
          {uploads.length ? (
            uploads.map((u) => (
              <tr
                key={u.id}
                className="log-row"
                tabIndex={0}
                onClick={() => onOpen(u.id)}
                onKeyDown={(e) => e.key === 'Enter' && onOpen(u.id)}
              >
                <td className="mono">#{u.id}</td>
                <td>
                  <div className="mono log-file">{u.fileName}</div>
                  <div className="dim log-sub">{u.businessObject}</div>
                </td>
                <td>
                  <span className="pod-chip">{u.podName}</span>
                </td>
                {showWorkspace && <td>{u.workspaceName}</td>}
                <td>
                  <StatePill label={u.status} />
                </td>
                <td className="dim">
                  {resultLine(u)} · {duration(u.durationSeconds)}
                </td>
                <td>{u.startedBy}</td>
                <td className="dim">{relTime(u.startedAt)}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={showWorkspace ? 8 : 7} className="empty-note">
                Nothing pushed yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </TableWrap>
  );
}
