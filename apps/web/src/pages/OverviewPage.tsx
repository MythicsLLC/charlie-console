/* Overview (admin): where things stand across every pod and workspace. */

import { PageHeader, Panel, PanelHeader, StatCard } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import { useOverview } from '../api/core';
import { useRuns } from '../api/runs';
import { RunModal, RunsTable } from '../features/runs/RunViews';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';

export function OverviewPage() {
  const overview = useOverview();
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

  if (!overview.data) return <PageState error={overview.error} />;
  const o = overview.data;

  return (
    <div className="page">
      {/* No action in the header: a workspace is made on the Workspaces page,
          where the ones that already exist are in front of you. */}
      <PageHeader title="Overview" intro="Where things stand across every pod and workspace." />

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

      {open !== null && <RunModal runId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
