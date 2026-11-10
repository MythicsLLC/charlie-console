/* Overview (admin): where things stand across every pod and workspace. */

import { Button, PageHeader, Panel, PanelHeader, StatCard } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import { useOverview } from '../api/core';
import { useRuns } from '../api/runs';
import { RunModal, RunsTable } from '../features/runs/RunViews';
import { WorkspaceWizard } from '../features/workspaces/WorkspaceWizard';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

export function OverviewPage() {
  const overview = useOverview();
  const runs = useRuns();
  const [creating, setCreating] = useState(false);
  // The page's own key: the one button in its header.
  usePageShortcuts([{ key: 'n', label: 'New workspace', run: () => setCreating(true) }]);
  const [open, setOpen] = useState<number | null>(null);

  if (!overview.data) return <PageState error={overview.error} />;
  const o = overview.data;

  return (
    <div className="page">
      <PageHeader
        title="Overview"
        intro="Where things stand across every pod and workspace."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            + New workspace
          </Button>
        }
      />

      <div className="stat-grid">
        <StatCard title="Workspaces" value={o.workspaces} />
        <StatCard
          title="Pods"
          value={o.pods}
          sub={o.podsWithoutCredentials ? `${o.podsWithoutCredentials} without credentials` : undefined}
        />
        <StatCard
          title="Rules"
          value={o.rules}
          sub={
            [
              o.rulesUnused ? `${o.rulesUnused} unused` : '',
              o.rulesAwaitingApproval
                ? `${plural(o.rulesAwaitingApproval, 'awaiting approval', 'awaiting approval')}`
                : '',
            ]
              .filter(Boolean)
              .join(' · ') || undefined
          }
        />
        <StatCard title="Runs" value={o.runs} />
      </div>

      <Panel>
        <PanelHeader
          title="Recent runs"
          actions={
            <Link className="btn btn-sm" to="/runs">
              View all
            </Link>
          }
        />
        <RunsTable
          runs={(runs.data ?? []).slice(0, 5)}
          label="Recent runs"
          showBy={false}
          empty={runs.isPending ? 'Loading…' : 'Nothing has been validated yet.'}
          onOpen={(r) => setOpen(r.id)}
        />
      </Panel>

      {creating && <WorkspaceWizard onClose={() => setCreating(false)} />}
      {open !== null && <RunModal runId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
