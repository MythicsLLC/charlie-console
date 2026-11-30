/* The business-object screen (§B4): clicking a business object in the tree
 * opens this in place of a component's steps. Three cards — Upload Customer
 * Data, Create DAT file, Push to cloud — then Upload to Cloud in place
 * under them, and the components with progress.
 *
 * Which components take part is a choice made here: a component the customer
 * has nothing for yet, or one being handled separately, is left out of the
 * .dat and the error report without being taken out of the workspace, so it
 * keeps its rows, its runs and its rules. The choice sits on the card for
 * the file it decides. */

import { Button, Checkbox, cx, EmptyNote, Modal, Panel, PanelHeader, Pill, StatePill, Tag } from '@charlie/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { BusinessObject, Component, Module, Pod } from '../../api/core';
import {
  downloadUrl,
  useGenerateDat,
  useJourneyActions,
  useLatestDat,
  type DatFile,
  type Journey,
} from '../../api/journey';
import { cssVar, widthPct } from '../../lib/css';
import { plural, relTime } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { PushActions, PushPanel } from './CloudUpload';
import { usePushState } from './usePush';
import { resultLine } from './pushText';
import { factsFor, stateOf, treeOrder, workbookOf } from './model';
import { generateBlocked, inFile } from './datGate';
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

/** Which of a business object's components take part in this load: their rows
 *  in the .dat, their flagged records in the error report. One left out keeps
 *  everything it has, which is what makes this different from taking it out
 *  of the workspace. */
function ChooseComponents({
  workspaceId,
  bo,
  components,
  journey,
  onClose,
}: {
  workspaceId: number;
  bo: BusinessObject;
  components: Component[];
  journey: Journey | undefined;
  onClose: () => void;
}) {
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [chosen, setChosen] = useState<number[]>(() => components.filter((c) => inFile(journey, c)).map((c) => c.id));
  const out = components.length - chosen.length;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Components in ${bo.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={actions.include.isPending}
            onClick={() =>
              quietly(
                run(
                  () => actions.include.mutateAsync({ boId: bo.id, componentIds: chosen }),
                  out
                    ? `${plural(chosen.length, 'component')} in ${bo.name}, ${out} left out`
                    : `Every component of ${bo.name} is in`,
                ).then(onClose),
              )
            }
          >
            {actions.include.isPending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        The ones that go into <span className="mono">{bo.name.replace(/\s+/g, '')}.dat</span> and into the error report.
        A component left out keeps its rows, its runs and its rules — it takes no part in this load, so the file does
        not wait for it to be validated either.
      </p>
      <div className="row-list picker-list">
        {treeOrder(components).map(({ component }) => {
          const state = stateOf(journey, component.id);
          return (
            <label className="row-item" key={component.id}>
              <div className="row-main">
                <Checkbox
                  checked={chosen.includes(component.id)}
                  onChange={() =>
                    setChosen(
                      chosen.includes(component.id)
                        ? chosen.filter((id) => id !== component.id)
                        : [...chosen, component.id],
                    )
                  }
                />
                <div>
                  <div className="row-title">
                    {component.name}
                    {component.mandatory && <Tag>mandatory</Tag>}
                  </div>
                  <div className="row-meta">
                    {state?.validatedAt
                      ? `Validated ${relTime(state.validatedAt)}`
                      : state?.transformedAt
                        ? `${plural(state.transformedRows, 'row')} staged, not validated yet`
                        : 'Nothing staged yet'}
                  </div>
                </div>
              </div>
            </label>
          );
        })}
      </div>
      {!chosen.length && (
        <p className="field-hint">Nothing is in the file. There has to be one component for there to be a .dat.</p>
      )}
    </Modal>
  );
}

function DatStatus({ dat }: { dat: DatFile }) {
  // Records a rule rejected are not in the file, and the record count alone
  // would not say that any were meant to be.
  const excluded = dat.components.reduce((sum, c) => sum + c.excluded, 0);
  return (
    <>
      <span className="mono">{dat.fileName}</span> · {plural(dat.components.length, 'component')} ·{' '}
      {plural(dat.records, 'record')}
      {excluded > 0 && ` (${plural(excluded, 'record')} rejected by validation)`} ·{' '}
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
  focusUpload,
  onUpload,
  onPickComponent,
}: {
  workspaceId: number;
  module: Module;
  bo: BusinessObject;
  components: Component[];
  journey: Journey | undefined;
  pod: Pod | undefined;
  /** Arrived here from the last step of a component's journey, which asked
   *  for the cloud upload: bring it into view rather than leave it below
   *  the fold on a business object with many components. */
  focusUpload?: boolean;
  onUpload: () => void;
  onPickComponent: (id: number) => void;
}) {
  const book = workbookOf(journey, bo.id);
  const matched = components.filter((c) => stateOf(journey, c.id)?.sheet).length;
  const validated = components.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
  const included = components.filter((c) => inFile(journey, c));
  const readyForFile = included.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
  const [choosing, setChoosing] = useState(false);
  const mandatory = components.filter((c) => c.mandatory);
  const mandatoryDone = mandatory.filter((c) => stateOf(journey, c.id)?.validatedAt).length;
  const file = `${bo.name.replace(/\s+/g, '')}.dat`;
  const latest = useLatestDat(workspaceId, bo.id);
  const generate = useGenerateDat(workspaceId, bo.id);
  const run = useRun();
  const dat = latest.data ?? null;
  const blocked = generateBlocked(bo, components, journey);
  const push = usePushState(workspaceId, bo.id);
  const lastPush = push.uploads?.[0];
  const upload = useRef<HTMLElement>(null);

  // Only on arrival, and only when asked: the panel polls while a push runs,
  // and a page that scrolls itself on every refresh is unusable.
  useEffect(() => {
    // `?.` on the call too: jsdom has no scrollIntoView, and a test that
    // renders this screen must not fail over where the page is scrolled.
    if (focusUpload) upload.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [focusUpload, bo.id]);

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
          /* The workbook that was uploaded, back out as it went in: the
             person reading this card is often not the person who uploaded
             it, and "which file is on here?" is answered by the file. Only
             when there is one - there is nothing to download otherwise. */
          corner={
            book ? (
              <a
                className="btn btn-sm"
                href={downloadUrl(workspaceId, `/business-objects/${bo.id}/workbook`)}
                download={book.fileName}
              >
                Download
              </a>
            ) : undefined
          }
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
            <Button onClick={onUpload} variant={book ? 'default' : 'primary'}>
              {book ? 'Upload again' : 'Upload Customer Data'}
            </Button>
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
                  <i style={widthPct(readyForFile, included.length)} />
                </span>
                {readyForFile} of {plural(included.length, 'component')} validated
                {included.length < components.length &&
                  ` \u00b7 ${components.length - included.length} left out of this file`}
              </>
            )
          }
          actions={
            <>
              <Button
                variant="primary"
                blockedReason={blocked}
                disabled={generate.isPending}
                onClick={() =>
                  quietly(
                    run(
                      () => generate.mutateAsync(),
                      (d) => `Generated ${d.fileName}`,
                      // The file is built from every validated component in
                      // the business object, so this is the one click before
                      // the push that is itself worth waiting on.
                      {
                        key: `dat:${bo.id}`,
                        title: `Generating ${bo.name}.dat`,
                        detail: `${plural(readyForFile, 'component')} going into the file`,
                      },
                    ),
                  )
                }
              >
                {generate.isPending ? 'Generating…' : dat ? 'Generate again' : 'Generate HDL'}
              </Button>
              {/* On this card because it is a decision about this file and
                  this load, and not about the catalog. */}
              <Button onClick={() => setChoosing(true)}>Choose components</Button>
            </>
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
          actions={<PushActions push={push} />}
        />
      </section>

      <section ref={upload} aria-label={`Upload ${bo.name} to the cloud`}>
        <PushPanel push={push} bo={bo} pod={pod} dat={dat} />
      </section>

      {choosing && (
        <ChooseComponents
          workspaceId={workspaceId}
          bo={bo}
          components={components}
          journey={journey}
          onClose={() => setChoosing(false)}
        />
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
                  {!inFile(journey, component) ? (
                    <Pill>Not in this file</Pill>
                  ) : ok ? (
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
