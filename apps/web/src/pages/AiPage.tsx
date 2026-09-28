/* AI assistant (admin): whether Claude can write rule SQL, and which model
 * does it. The API key lives in the server's .env, never in the browser. */

import { Button, PageHeader, Panel, PanelHeader, Pill, TableWrap } from '@charlie/ui';

import { EFFORTS, useAiModelActions, useAiModels, useAiStatus } from '../api/runs';
import { quietly, useRun } from '../lib/useRun';
import { PageState } from '../lib/Loading';

export function AiPage() {
  const status = useAiStatus();
  const models = useAiModels();
  const change = useAiModelActions();
  const run = useRun();

  if (!status.data || !models.data) return <PageState error={status.error ?? models.error} />;
  const s = status.data;

  return (
    <div className="page">
      <PageHeader title="AI assistant" intro="Turns plain English into verified SQL." />

      <Panel>
        <PanelHeader
          title="Status"
          intro={s.note}
          actions={
            <Pill tone={s.configured ? 'success' : 'warning'} dot>
              {s.configured ? 'Claude available' : 'Off'}
            </Pill>
          }
        />
        <TableWrap label="What the assistant needs">
          <table className="table">
            <thead>
              <tr>
                <th>Needs</th>
                <th>State</th>
                <th>How to get it</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <b>API key</b>
                </td>
                <td>{s.apiKeySet ? 'Set' : <span className="dim">Not set</span>}</td>
                <td className="mono dim">ANTHROPIC_API_KEY in the server&apos;s .env, then ./deploy.sh up</td>
              </tr>
              <tr>
                <td>
                  <b>Active model</b>
                </td>
                <td>
                  {s.activeModel ? <span className="mono">{s.activeModel}</span> : <span className="dim">None</span>}
                </td>
                <td className="dim">Use this, below</td>
              </tr>
              <tr>
                <td>
                  <b>Allowance</b>
                </td>
                <td>{s.requestsPerHour} per person per hour</td>
                <td className="mono dim">AI_REQUESTS_PER_HOUR</td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
        {s.lastError && <div className="verdict err panel-inset">Last problem: {s.lastError}</div>}
      </Panel>

      <Panel>
        <PanelHeader title="Models" intro="The active model writes the SQL." />
        <TableWrap label="Models">
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Good for</th>
                <th>Effort</th>
                <th>
                  <span className="visually-hidden">Status</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {models.data.map((m) => (
                <tr key={m.id}>
                  <td>
                    <b>{m.name}</b>
                    <br />
                    <span className="mono dim">{m.modelId}</span>
                  </td>
                  <td>{m.role}</td>
                  <td>
                    {m.supportsEffort ? (
                      <select
                        className="effort-select"
                        aria-label={`Effort for ${m.name}`}
                        value={m.effort}
                        onChange={(e) =>
                          quietly(
                            run(
                              () => change.mutateAsync({ id: m.id, effort: e.target.value }),
                              `Effort set to ${e.target.value}`,
                            ),
                          )
                        }
                      >
                        {EFFORTS.map((e) => (
                          <option key={e}>{e}</option>
                        ))}
                      </select>
                    ) : (
                      <span className="dim" title="This model takes no effort setting">
                        —
                      </span>
                    )}
                  </td>
                  <td className="right">
                    {m.active ? (
                      <Pill tone="success" dot>
                        Active
                      </Pill>
                    ) : (
                      <Button
                        size="sm"
                        aria-label={`Use ${m.name}`}
                        onClick={() =>
                          quietly(run(() => change.mutateAsync({ id: m.id, active: true }), `${m.name} is now active`))
                        }
                      >
                        Use this
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        <div className="tab-note">
          Generated SQL is checked against the component&apos;s schema before it can be saved: unknown tables and
          anything that writes are refused. It is saved as a draft, tested in the sandbox and approved like any other
          rule. Every request, and its answer, is kept in the audit trail.
        </div>
      </Panel>
    </div>
  );
}
