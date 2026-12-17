/* An opened workspace: the HDL structure tree on the left, and either a
 * business object's screen or a component's journey on the right. What's
 * open lives in the URL (?bo=, ?c=, &step=), so reloads and links keep it. */

import { EmptyNote, Panel } from '@charlie/ui';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useSignedIn } from '../api/auth';
import { useCatalog, usePods, useWorkspaces } from '../api/core';
import { useJourney } from '../api/journey';
import { useCrumbs } from '../app/crumbs';
import { BoScreen } from '../features/journey/BoScreen';
import { CustomerDataModal } from '../features/journey/CustomerDataModal';
import { Journey } from '../features/journey/Journey';
import { factsFor, stateOf, workbookOf, workspaceTree } from '../features/journey/model';
import { STEPS } from '../features/journey/status';
import { TreePane } from '../features/journey/TreePane';
import { StructureEditor } from '../features/workspaces/StructureEditor';
import { PageState } from '../lib/Loading';
import { PageKeys } from '../lib/ShortcutsProvider';
import type { Shortcut } from '../lib/shortcuts';

/** Which step a component opens on: Attributes, the second. One place, so
 *  the click in the tree, a deep link with no step, and the step the page
 *  draws cannot drift apart. */
const OPENS_ON = STEPS.findIndex((s) => s.id === 'attributes') + 1;

export function WorkspaceDetailPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const { id } = useParams();
  const workspaceId = Number(id);
  const workspaces = useWorkspaces();
  const catalog = useCatalog();
  const pods = usePods();
  const journey = useJourney(workspaceId);
  const [params, setParams] = useSearchParams();
  const [uploadFor, setUploadFor] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);

  const workspace = workspaces.data?.find((w) => w.id === workspaceId);
  const tree = workspace && catalog.data ? workspaceTree(catalog.data, workspace.componentIds) : [];
  const flat = tree.flatMap((m) => m.bos.flatMap((b) => b.components.map((c) => ({ ...m, ...b, component: c }))));

  // Selection from the URL, defaulting to the first business object.
  const componentId = Number(params.get('c')) || null;
  const picked = flat.find((f) => f.component.id === componentId);
  const boId = picked?.bo.id ?? (Number(params.get('bo')) || tree[0]?.bos[0]?.bo.id || null);
  const boEntry = tree.flatMap((m) => m.bos.map((b) => ({ module: m.module, ...b }))).find((b) => b.bo.id === boId);

  /* A component opens on Attributes, every time. It used to open on
     whichever step was its first to-do, which meant the same click landed
     somewhere different on each component, and on a component in the middle
     of its journey it landed somewhere nobody asked to be. The step is still
     pinned in the URL, so finishing one does not move the page underneath
     the person, and a link to a step is still a link to that step. */
  const pinned = Number(params.get('step')) || null;
  useEffect(() => {
    if (picked && !pinned) {
      setParams({ c: String(picked.component.id), step: String(OPENS_ON) }, { replace: true });
    }
  }, [picked, pinned, setParams]);

  useCrumbs(
    workspace
      ? [
          workspace.name,
          ...(boEntry && !picked ? [boEntry.module.name] : []),
          ...(boEntry ? [boEntry.bo.name] : []),
          ...(picked ? [picked.component.name] : []),
        ]
      : null,
  );

  if (workspaces.data && !workspace) {
    return (
      <div className="page">
        <Panel>
          <EmptyNote>That workspace doesn&apos;t exist, or you don&apos;t have access to it.</EmptyNote>
        </Panel>
      </div>
    );
  }
  if (!workspace || !catalog.data) return <PageState error={workspaces.error ?? catalog.error} />;

  const pod = pods.data?.find((p) => p.id === workspace.podId);
  const facts = picked ? factsFor(picked.component, picked.bo.id, journey.data) : null;
  const step = pinned ?? OPENS_ON;

  const pickBo = (bo: number) => setParams({ bo: String(bo) });
  // The journey's last step hands over to the business object's screen, at
  // its cloud upload; `push` in the URL is what tells the screen to show it.
  const goToUpload = (bo: number) => setParams({ bo: String(bo), push: '1' });
  const pickComponent = (c: number) => setParams({ c: String(c), step: String(OPENS_ON) });
  const goStep = (n: number) => picked && setParams({ c: String(picked.component.id), step: String(n) });

  /* The page's keys. This is the page somebody spends an afternoon in, so it
   * is the one that earns a full set: the journey's own footer (back, next),
   * a digit per step so a known step is one press rather than eight, the
   * workbook the first step wants, the next and previous component in the
   * tree, and - for an administrator - the structure behind the tree.
   *
   * Everything but the last needs a component open: on a business object's
   * screen there is no journey to step through, so they are offered and
   * greyed rather than quietly doing nothing. */
  const at = picked ? flat.findIndex((f) => f.component.id === picked.component.id) : -1;
  const sibling = (to: number): (typeof flat)[number] | null => (at < 0 ? null : (flat[to] ?? null));
  const after = sibling(at + 1);
  const before = sibling(at - 1);
  const keys: Shortcut[] = [
    {
      key: 'b',
      label: step > 1 && picked ? `Back to ${STEPS[step - 2]!.label}` : 'Back a step — this is the first',
      disabled: !picked || step <= 1,
      run: () => goStep(step - 1),
    },
    {
      key: 'n',
      label: picked && step < STEPS.length ? `Next: ${STEPS[step]!.label}` : 'Next step — this is the last',
      disabled: !picked || step >= STEPS.length,
      run: () => goStep(step + 1),
    },
    {
      key: 'u',
      label: boEntry ? `Upload the ${boEntry.bo.name} workbook` : 'Upload a workbook — open a business object first',
      disabled: !boEntry,
      run: () => boEntry && setUploadFor(boEntry.bo.id),
    },
    {
      key: 'j',
      label: after ? `Next component: ${after.component.name}` : 'Next component — this is the last',
      disabled: !after,
      run: () => after && pickComponent(after.component.id),
    },
    {
      key: 'k',
      label: before ? `Previous component: ${before.component.name}` : 'Previous component — this is the first',
      disabled: !before,
      run: () => before && pickComponent(before.component.id),
    },
    ...STEPS.map((s, i) => ({
      key: String(i + 1),
      label: `${picked ? 'Go to' : 'Step'} ${i + 1}: ${s.label}`,
      disabled: !picked,
      run: () => goStep(i + 1),
    })),
    ...(admin ? [{ key: 'e', label: `Edit what ${workspace.name} loads`, run: () => setEditing(true) }] : []),
  ];

  return (
    <div className="page fill">
      <PageKeys shortcuts={keys} />
      <div className="workspace-grid">
        <TreePane
          workspace={workspace}
          pod={pod}
          tree={tree}
          journey={journey.data}
          selection={{ boId, componentId: picked?.component.id ?? null }}
          admin={admin}
          onPickBo={pickBo}
          onPickComponent={pickComponent}
          onEditStructure={() => setEditing(true)}
        />
        {/* One state at a time. The journey decides what every step says
            about itself, so until it has arrived there is nothing honest to
            draw: built from no journey at all, each step reads "To do" and
            each gate reads as though nothing had been done, and the whole
            page rewrites itself a moment later. An error used to be shown
            *above* that same wrong page rather than instead of it. */}
        <div className={picked ? 'detail-pane' : 'detail-pane bo-pane'}>
          {journey.error ? (
            <PageState error={journey.error} />
          ) : journey.isPending ? (
            <PageState />
          ) : picked && facts ? (
            <Journey
              module={picked.module}
              bo={picked.bo}
              component={picked.component}
              facts={facts}
              step={step}
              onStep={goStep}
              onGoToUpload={() => goToUpload(picked.bo.id)}
              panelProps={{
                workspaceId,
                state: stateOf(journey.data, picked.component.id),
                workbookFile: workbookOf(journey.data, picked.bo.id)?.fileName ?? null,
                workbookStatus: workbookOf(journey.data, picked.bo.id)?.status ?? '',
                me,
                onUpload: () => setUploadFor(picked.bo.id),
              }}
            />
          ) : boEntry ? (
            <BoScreen
              // Keyed like the journey's step panel, and for the same
              // reason: a different business object is a different page,
              // and what this screen is holding about one is never about
              // the next.
              key={boEntry.bo.id}
              workspaceId={workspaceId}
              module={boEntry.module}
              bo={boEntry.bo}
              components={boEntry.components}
              journey={journey.data}
              pod={pod}
              focusUpload={params.get('push') === '1'}
              onUpload={() => setUploadFor(boEntry.bo.id)}
            />
          ) : (
            <Panel>
              <EmptyNote>This workspace carries no HDL components yet.</EmptyNote>
            </Panel>
          )}
        </div>
      </div>

      {uploadFor !== null &&
        (() => {
          const entry = tree.flatMap((m) => m.bos).find((b) => b.bo.id === uploadFor);
          return entry ? (
            <CustomerDataModal
              workspaceId={workspaceId}
              bo={entry.bo}
              components={entry.components}
              journey={journey.data}
              admin={me.role === 'admin'}
              onClose={() => setUploadFor(null)}
            />
          ) : null;
        })()}
      {editing && <StructureEditor workspace={workspace} onClose={() => setEditing(false)} />}
    </div>
  );
}
