/* The business-object screen (§B4): clicking a business object in the tree
 * opens this in place of a component's steps. Three cards — Upload Customer
 * Data, Create DAT file, Push to cloud — then the components with progress. */

import { Button, cx, EmptyNote, Panel, PanelHeader, Pill, StatePill } from '@charlie/ui';
import { useState, type ReactNode } from 'react';

import type { BusinessObject, Component, Module, Pod } from '../../api/core';
import { downloadUrl, useGenerateDat, useLatestDat, type DatFile, type Journey } from '../../api/journey';
import { cssVar, widthPct } from '../../lib/css';
import { plural, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { useUploads } from '../../api/uploads';
import { PushDialog } from './PushDialog';
import { resultLine } from './pushText';
import { factsFor, stateOf, treeOrder, workbookOf } from './model';
import { progress } from './status';

function Card({
  icon,
  tone,
  title,
  body,
  status,
  actions,
  featured,
  corner,
}: {
  icon: string;
  tone?: string;
  title: string;
  body: ReactNode;
  status: ReactNode;
  actions: ReactNode;
  featured?: boolean;
  corner?: ReactNode;
}) {
  return (
    <article className={cx('bo-card', featured && 'is-featured')}>
      <div className="bo-card-top">
        <div className={cx('bo-card-icon', tone)} aria-hidden="true">
          {icon}
        </div>
        {corner}
      </div>
      <h3 className="bo-card-title">{title}</h3>
      <p className="bo-card-body">{body}</p>
      <div className="bo-card-status">{status}</div>
      <div className="bo-card-actions">{actions}</div>
    </article>
  );
}

/** Why Generate HDL can't run yet, or undefined when it can. */
function generateBlocked(bo: BusinessObject, components: Component[], journey: Journey | undefined) {
  const ok = (c: Component) => !!stateOf(journey, c.id)?.validatedAt;
  const missing = components.filter((c) => c.mandatory && !ok(c)).map((c) => c.name);
  if (missing.length) return `Validate the mandatory components first: ${missing.join(', ')}`;
  if (!components.some(ok)) return `Validate a component of ${bo.name} first`;
  return undefined;
}

function DatStatus({ dat }: { dat: DatFile }) {
  // Records a rule rejected are not in the file, and the record count alone
  // would not say that any were meant to be.
  const excluded = dat.components.reduce((sum, c) => sum + c.excluded, 0);
  return (
    <>
      <span className="mono">{dat.fileName}</span> · {plural(dat.components.length, 'component')} ·{' '}
      {plural(dat.records, 'record')}
      {excluded > 0 && ` (${plural(excluded, 'record')} left out by a rule)`} ·{' '}
      {Math.max(1, Math.round(dat.size / 1024))} KB · by {dat.createdBy} {relTime(dat.createdAt)}
      <div className="bo-dat-meta">
        <span className="mono" title={`SHA-256 ${dat.sha256}`}>
          sha256 {dat.sha256.slice(0, 12)}
        </span>
        {dat.outOfDate ? (
          <Pill tone="warning" dot>
            Out of date: {dat.staleComponents.join(', ')} changed
          </Pill>
        ) : (
          <Pill tone="success" dot>
            Current
          </Pill>
        )}
      </div>
    </>
  );
}

export function BoScreen({
  workspaceId,
  module,
  bo,
  components,
  journey,
  pod,
  onUpload,
  onPickComponent,
}: {
  workspaceId: number;
  module: Module;
  bo: BusinessObject;
  components: Component[];
  journey: Journey | undefined;
  pod: Pod | undefined;
  onUpload: () => void;
  onPickComponent: (id: number) => void;
}) {
  const book = workbookOf(journey, bo.id);
  const matched = components.filter((c) => stateOf(journey, c.id)?.sheet).length;
  const validated = components.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
  const mandatory = components.filter((c) => c.mandatory);
  const mandatoryDone = mandatory.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
  const file = `${bo.name.replace(/\s+/g, '')}.dat`;
  const latest = useLatestDat(workspaceId, bo.id);
  const generate = useGenerateDat(workspaceId, bo.id);
  const run = useRun();
  const dat = latest.data ?? null;
  const blocked = generateBlocked(bo, components, journey);
  const pushes = useUploads(workspaceId, bo.id);
  const lastPush = pushes.data?.[0];
  const [pushing, setPushing] = useState(false);

  return (
    <div className="bo-screen">
      <header className="bo-hero">
        <div className="bo-hero-text">
          <div className="bo-kicker">{module.name} · Business object</div>
          <h1>{bo.name}</h1>
          <div className="bo-facts">
            <span>
              <b>{components.length}</b> {components.length === 1 ? 'component' : 'components'}
            </span>
            <span>
              <b>
                {mandatoryDone}/{mandatory.length}
              </b>{' '}
              mandatory validated
            </span>
            <span>
              <b>{validated}</b> ready for the cloud
            </span>
          </div>
        </div>
      </header>

      <section className="bo-cards" aria-label={`${bo.name} actions`}>
        <Card
          icon="▦"
          tone="is-green"
          title="Upload Customer Data"
          body={`One workbook for all of ${bo.name}, with a sheet per component.`}
          status={
            book ? (
              <>
                <Pill tone="success" dot>
                  Uploaded
                </Pill>{' '}
                <span className="mono">{book.fileName}</span> · {matched} of {plural(components.length, 'sheet')} ·{' '}
                {relTime(book.uploadedAt)}
              </>
            ) : (
              <Pill>No workbook yet</Pill>
            )
          }
          actions={
            <>
              <Button onClick={onUpload} variant={book ? 'default' : 'primary'}>
                {book ? 'Upload again' : 'Upload Customer Data'}
              </Button>
              {/* The same workbook back the other way: a tab per component,
                  holding the records their validations flagged and why. */}
              {book && (
                <a className="btn" href={downloadUrl(workspaceId, `/business-objects/${bo.id}/failures`)}>
                  Failed records
                </a>
              )}
            </>
          }
        />
        <Card
          icon="⇪"
          tone="is-accent"
          featured
          corner={
            dat ? (
              <a
                className="btn btn-sm"
                href={downloadUrl(workspaceId, `/business-objects/${bo.id}/dat/${dat.id}/download`)}
                download={dat.fileName}
              >
                Download HDL file
              </a>
            ) : (
              <Button size="sm" blockedReason="Generate the file first">
                Download HDL file
              </Button>
            )
          }
          title="Create DAT file"
          body={
            <>
              Bundle validated components into one <span className="mono">{file}</span>.
            </>
          }
          status={
            dat ? (
              <DatStatus dat={dat} />
            ) : (
              <>
                <span className="bo-meter">
                  <i style={widthPct(validated, components.length)} />
                </span>
                {validated} of {plural(components.length, 'component')} validated
              </>
            )
          }
          actions={
            <Button
              variant="primary"
              blockedReason={blocked}
              disabled={generate.isPending}
              onClick={() =>
                quietly(
                  run(
                    () => generate.mutateAsync(),
                    (d) => `Generated ${d.fileName}`,
                  ),
                )
              }
            >
              {generate.isPending ? 'Generating…' : dat ? 'Generate again' : 'Generate HDL'}
            </Button>
          }
        />
        <Card
          icon="☁"
          title="Push to cloud"
          body={
            lastPush
              ? `Last push to ${lastPush.podName}: ${resultLine(lastPush)}.`
              : `Nothing pushed to ${pod?.name ?? 'the pod'} yet. Create a DAT file first.`
          }
          status={
            lastPush ? (
              <>
                <StatePill label={lastPush.status} /> <span className="mono">{lastPush.fileName}</span> · by{' '}
                {lastPush.startedBy} {relTime(lastPush.startedAt)}
              </>
            ) : (
              <Pill>Not pushed</Pill>
            )
          }
          actions={<Button onClick={() => setPushing(true)}>Open Upload to Cloud</Button>}
        />
      </section>

      {pushing && (
        <PushDialog workspaceId={workspaceId} bo={bo} pod={pod} dat={dat} onClose={() => setPushing(false)} />
      )}

      <Panel className="bo-comps">
        <PanelHeader title="Components" intro="Open one to see its steps." />
        <div className="bo-comp-list">
          {components.length ? (
            treeOrder(components).map(({ component, depth }) => {
              const { done, total } = progress(factsFor(component, bo.id, journey));
              const ok = !!stateOf(journey, component.id)?.validatedAt;
              return (
                <button
                  type="button"
                  key={component.id}
                  className="bo-comp"
                  style={cssVar('--depth', depth)}
                  onClick={() => onPickComponent(component.id)}
                >
                  <span className="bo-comp-name">
                    {component.name}
                    {component.mandatory && (
                      <>
                        {' '}
                        <span className="bo-req" title="Mandatory">
                          *
                        </span>
                      </>
                    )}
                  </span>
                  <span className="bo-comp-progress">
                    <span className="bo-meter">
                      <i style={widthPct(done, total)} />
                    </span>
                    <span>
                      {done} of {total} steps
                    </span>
                  </span>
                  {ok ? (
                    <Pill tone="success" dot>
                      Validated
                    </Pill>
                  ) : (
                    <Pill>In progress</Pill>
                  )}
                  <span className="bo-comp-chev" aria-hidden="true">
                    ›
                  </span>
                </button>
              );
            })
          ) : (
            <EmptyNote>No components in {bo.name} yet.</EmptyNote>
          )}
        </div>
      </Panel>
    </div>
  );
}
