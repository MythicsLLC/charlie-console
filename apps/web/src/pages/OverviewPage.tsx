/* Overview (admin): where things stand across every pod and workspace. */

import { Button, PageHeader, Panel, PanelHeader, StatCard, TableWrap } from '@charlie/ui';
import { useState } from 'react';
import { Link } from 'react-router';

import { useOverview } from '../api/core';
import { WorkspaceWizard } from '../features/workspaces/WorkspaceWizard';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';

export function OverviewPage() {
  const overview = useOverview();
  const [creating, setCreating] = useState(false);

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
        <TableWrap label="Recent runs">
          <table className="table">
            <thead>
              <tr>
                <th>Run</th>
                <th>Workspace</th>
                <th>Component</th>
                <th>Result</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={5} className="empty-note">
                  Nothing has been validated yet.
                </td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
      </Panel>

      {creating && <WorkspaceWizard onClose={() => setCreating(false)} />}
    </div>
  );
}
