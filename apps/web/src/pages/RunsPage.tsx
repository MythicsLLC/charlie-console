/* Run history: every validation run, newest first (analysts see the runs in
 * their workspaces). */

import { PageHeader, Panel } from '@charlie/ui';
import { useState } from 'react';

import { useSignedIn } from '../api/auth';
import { useRuns } from '../api/runs';
import { RunModal, RunsTable } from '../features/runs/RunViews';
import { PageState } from '../lib/Loading';

export function RunsPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const runs = useRuns();
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="page">
      <PageHeader
        title="Run history"
        intro={admin ? 'Every validation run, newest first.' : 'Validation runs in your workspaces, newest first.'}
      />
      {runs.data ? (
        <Panel>
          <RunsTable
            runs={runs.data}
            label="Run history"
            showBy={admin}
            empty="No runs recorded yet. Validate a component in a workspace to start."
            onOpen={(r) => setOpen(r.id)}
          />
        </Panel>
      ) : (
        <PageState error={runs.error} />
      )}
      {open !== null && <RunModal runId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
