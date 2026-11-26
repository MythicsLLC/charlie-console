/* Run history: every validation run, newest first (analysts see the runs in
 * their workspaces). */

import { PageHeader, Panel } from '@charlie/ui';
import { useState } from 'react';

import { useSignedIn } from '../api/auth';
import { useRuns } from '../api/runs';
import { RunModal, RunsTable } from '../features/runs/RunViews';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

export function RunsPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const runs = useRuns();
  const [open, setOpen] = useState<number | null>(null);

  /* The page's own key. The runs arrive newest first, so the one at the top
   * of the recent five is the one `r` opens. */
  const newest = runs.data?.[0] ?? null;
  usePageShortcuts([
    {
      key: 'r',
      label: newest ? `Open the newest run (${newest.componentName})` : 'Open the newest run — nothing has run yet',
      disabled: !newest,
      run: () => newest && setOpen(newest.id),
    },
  ]);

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
