/* The customer dashboard (Phase 5): what was loaded into your pods, and how
 * it went. A card per pod filters the pushes below; a row opens its status.
 * Read-only: customers never see workspaces, files, logs or credentials. */

import { Badge, cx, EmptyNote, PageHeader, Panel, PanelHeader } from '@charlie/ui';
import { useState } from 'react';

import { uploadsCsvUrl, useDashboard } from '../api/audit';
import { UploadModal } from '../features/uploads/UploadModal';
import { UploadsTable } from '../features/uploads/UploadsTable';
import { plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';

export function DashboardPage() {
  const board = useDashboard();
  const [podId, setPodId] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const uploads = (board.data?.uploads ?? []).filter((u) => podId === null || u.podId === podId);

  return (
    <div className="page">
      <PageHeader
        title="Dashboard"
        intro="What was loaded into your pods, and how it went."
        actions={
          <a className="btn" href={uploadsCsvUrl(null, podId)} download>
            Export CSV
          </a>
        }
      />
      {board.data ? (
        <>
          {board.data.pods.length ? (
            <div className="stat-grid dash-pods">
              {board.data.pods.map((pod) => (
                <button
                  type="button"
                  key={pod.id}
                  className={cx(
                    'stat-card dash-pod',
                    podId === pod.id && 'is-focus',
                    podId !== null && podId !== pod.id && 'is-dim',
                  )}
                  aria-pressed={podId === pod.id}
                  onClick={() => setPodId(podId === pod.id ? null : pod.id)}
                >
                  <h3>
                    {pod.name} <Badge>{pod.env}</Badge>
                  </h3>
                  <div className="val">{pod.pushes}</div>
                  <div className="sub">
                    {pod.succeeded} succeeded · {pod.withErrors} with errors · {pod.failed} failed
                    {pod.running ? ` · ${pod.running} running` : ''}
                  </div>
                  <div className="sub">
                    {pod.lastPushAt ? `Last push ${relTime(pod.lastPushAt)}` : 'Nothing pushed yet'}
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyNote>No pods are linked to your account yet. Ask your Mythics contact.</EmptyNote>
          )}
          <Panel>
            <PanelHeader
              title={podId === null ? 'Pushes' : `Pushes to ${board.data.pods.find((p) => p.id === podId)?.name}`}
              intro={plural(uploads.length, 'push', 'pushes') + ', newest first.'}
            />
            <UploadsTable uploads={uploads} label="Pushes" onOpen={setOpen} showWorkspace={false} />
          </Panel>
        </>
      ) : (
        <PageState error={board.error} />
      )}
      {open !== null && <UploadModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
