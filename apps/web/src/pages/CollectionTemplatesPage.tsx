/* Data collection templates: the business objects the customer is asked to
 * fill in, and the one place to get the current workbook for any of them.
 *
 * An implementation starts before there is any data. The consultant sends
 * the customer a workbook per business object - one for Worker, one for
 * Organization - and gets it back filled in, which is what later becomes the
 * Customer Data upload inside a workspace. Those workbooks lived in email,
 * so the newest one was whoever's inbox you asked.
 *
 * The tree is the console's own business objects, grouped by module, as far
 * as the object and no further - because that is how a template is sent and
 * how it comes back: one workbook for the whole object. One list of business
 * objects for the console, with the workbook a column on it (a0050), and two
 * standalone pages reading it. The HDL Library draws what loads: components,
 * their nesting, their golden templates. This page draws what is collected.
 * Neither shows the other's side, and nothing on this page mentions a
 * component - the only thing it is told is whether the Library holds any,
 * because an object the Library loads is not deleted from here.
 *
 * Cards rather than a table. A table answers "compare this column down the
 * list", and there is no column here worth reading down - the file names
 * are unrelated, the sizes mean nothing next to each other. The question is
 * one object at a time: has this one got its workbook, and how do I get it.
 * So each object is a card that answers it on its face, tinted along its
 * spine by that answer, and everything else about it is in the dialog
 * behind the card: what is there, how to get it, and for an administrator
 * how to change it.
 */

import { Button, ConfirmModal, cx, Modal, PageHeader, Panel, PanelHeader, Pill, StatCard } from '@charlie/ui';
import { type CSSProperties, type FormEvent, useRef, useState } from 'react';

import { useSignedIn } from '../api/auth';
import {
  flattenCollection,
  useCollectionActions,
  useCollectionTemplates,
  type CollectionModule,
  type CollectionObject,
} from '../api/collection';
import { CollectionTemplateModal } from '../features/catalog/CollectionTemplateModal';
import { fileSize, plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { usePageShortcuts } from '../lib/shortcuts';
import { quietly, useRun } from '../lib/useRun';

/** What the page is showing: everything, or only one side of the one
 *  question it asks. */
type Show = 'all' | 'held' | 'waiting';

const TABS: Array<{ id: Show; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'held', label: 'With a template' },
  { id: 'waiting', label: 'Waiting' },
];

/** A module or a business object, being added or renamed. A name is all
 *  either of them is, so one dialog does both for both. */
type Naming =
  { kind: 'module'; module?: CollectionModule } | { kind: 'object'; module: CollectionModule; bo?: CollectionObject };

/** What a delete is about to take, and what it would take with it. */
type Removal =
  | { kind: 'module'; module: CollectionModule }
  | { kind: 'object'; module: CollectionModule; bo: CollectionObject }
  | { kind: 'template'; module: CollectionModule; bo: CollectionObject };

function NameModal({ naming, onClose }: { naming: Naming; onClose: () => void }) {
  const { addModule, renameModule, addObject, updateObject } = useCollectionActions();
  const run = useRun();
  const existing = naming.kind === 'module' ? naming.module : naming.bo;
  const noun = naming.kind === 'module' ? 'module' : 'business object';
  const [name, setName] = useState(existing?.name ?? '');
  const trimmed = name.trim();

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!trimmed) return;
    const save = () => {
      if (naming.kind === 'module') {
        return naming.module
          ? renameModule.mutateAsync({ id: naming.module.id, name: trimmed })
          : addModule.mutateAsync(trimmed);
      }
      return naming.bo
        ? updateObject.mutateAsync({ id: naming.bo.id, name: trimmed })
        : addObject.mutateAsync({ moduleId: naming.module.id, name: trimmed });
    };
    quietly(run(save, existing ? `Renamed to ${trimmed}` : `Added ${trimmed}`).then(onClose));
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={existing ? `Rename ${existing.name}` : `New ${noun}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!trimmed} onClick={() => submit()}>
            {existing ? 'Save' : `Add ${noun}`}
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        {naming.kind === 'object' && !naming.bo && (
          <p className="pick-intro">
            A business object the customer fills a workbook in for, under <b>{naming.module.name}</b>. It is the
            console&rsquo;s one list of business objects, so the HDL Library gets it too &mdash; with nothing under it
            until somebody there adds a component.
          </p>
        )}
        <div className="form-field full">
          <label htmlFor="col_name">{naming.kind === 'module' ? 'Module name' : 'Business object name'}</label>
          <input id="col_name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** What a delete takes, said plainly before it happens. Three different
 *  sentences, because a module, an object and a workbook are three
 *  different losses. */
function RemoveModal({
  removal,
  onConfirm,
  onClose,
}: {
  removal: Removal;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const said =
    removal.kind === 'module'
      ? {
          title: `Delete ${removal.module.name}`,
          confirmLabel: 'Delete module',
          body: 'The module goes off the console, here and in the HDL Library. It is empty, so nothing goes with it.',
        }
      : removal.kind === 'object'
        ? {
            title: `Delete ${removal.bo.name}`,
            confirmLabel: 'Delete business object',
            body: (
              <>
                {removal.bo.name} is not collected any more
                {removal.bo.template ? (
                  <>
                    , and its workbook <span className="mono">{removal.bo.template.fileName}</span> goes with it
                  </>
                ) : null}
                . It is the console&rsquo;s one list of business objects, so it goes off the HDL Library&rsquo;s tree as
                well &mdash; it has nothing under it there. Anyone who has already downloaded the workbook keeps their
                copy.
              </>
            ),
          }
        : {
            title: `Delete the template for ${removal.bo.name}`,
            confirmLabel: 'Delete',
            body: (
              <p>
                <span className="mono">{removal.bo.template?.fileName}</span> goes out of the library. {removal.bo.name}{' '}
                stays, waiting for another — and anyone who has already downloaded this one keeps their copy.
              </p>
            ),
          };

  return (
    <ConfirmModal
      open
      onOpenChange={(isOpen) => !isOpen && onClose()}
      danger
      title={said.title}
      confirmLabel={said.confirmLabel}
      onConfirm={onConfirm}
    >
      {said.body}
    </ConfirmModal>
  );
}

export function CollectionTemplatesPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const templates = useCollectionTemplates();
  const { removeModule, removeObject, removeTemplate } = useCollectionActions();
  const run = useRun();
  const [open, setOpen] = useState<{ module: CollectionModule; bo: CollectionObject } | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [show, setShow] = useState<Show>('all');
  const [text, setText] = useState('');
  const filterBox = useRef<HTMLInputElement | null>(null);

  usePageShortcuts([
    { key: '/', label: 'Filter the business objects', run: () => filterBox.current?.focus() },
    {
      key: 'w',
      label: show === 'waiting' ? 'Show every business object again' : 'Show the ones still waiting for a template',
      run: () => setShow((current) => (current === 'waiting' ? 'all' : 'waiting')),
    },
  ]);

  if (!templates.data) return <PageState error={templates.error} />;
  const modules = templates.data;

  const every = flattenCollection(modules);
  const held = every.filter(({ bo }) => bo.template !== null);
  const newest = held.reduce<{ module: CollectionModule; bo: CollectionObject } | null>(
    (latest, one) => (!latest || one.bo.template!.uploadedAt > latest.bo.template!.uploadedAt ? one : latest),
    null,
  );

  const needle = text.trim().toLowerCase();
  /* Modules keep their place and their heading; what the filter takes out is
     cards. A module with nothing left to show is left out altogether, because
     an empty heading reads as a module with no business objects - except for
     an administrator looking at everything, who is the one person who needs
     to see an empty module, to put something in it or take it away. */
  const shown = modules
    .map((module) => ({
      module,
      objects: module.businessObjects.filter(
        (bo) =>
          (show === 'all' || (show === 'held') === (bo.template !== null)) &&
          (!needle || `${module.name} ${bo.name}`.toLowerCase().includes(needle)),
      ),
    }))
    .filter(
      ({ module, objects }) => objects.length || (admin && show === 'all' && !needle && !module.businessObjects.length),
    );

  /** Why a consultant cannot open an object that has nothing yet: the dialog
   *  would have nothing in it and nothing to offer them. */
  const blocked = (bo: CollectionObject) =>
    !admin && bo.template === null ? 'No template yet — an administrator adds it' : undefined;

  /** Why this page will not delete some business objects: it is the one list,
   *  so the HDL Library's components, workspace links and rules would go with
   *  the object - and this page cannot show you any of them first. */
  const undeletable = (bo: CollectionObject) =>
    bo.componentCount > 0
      ? `${bo.name} is loaded by the HDL Library — delete it there, or delete its template here`
      : undefined;

  function confirmRemoval() {
    if (!removal) return;
    const gone =
      removal.kind === 'module'
        ? run(() => removeModule.mutateAsync(removal.module.id), `${removal.module.name} is off the page`)
        : removal.kind === 'object'
          ? run(() => removeObject.mutateAsync(removal.bo.id), `${removal.bo.name} is not collected any more`)
          : run(
              () => removeTemplate.mutateAsync(removal.bo.id),
              `${removal.bo.name} has no data collection template now`,
            );
    quietly(gone.then(() => setRemoval(null)));
  }

  return (
    <div className="page">
      <PageHeader
        title="Data collection templates"
        intro={
          admin
            ? 'One workbook per business object, for consultants to send the customer. You keep the list and the files.'
            : 'One workbook per business object, to send the customer. Download the current one here.'
        }
        actions={
          admin ? (
            <Button variant="primary" onClick={() => setNaming({ kind: 'module' })}>
              New module
            </Button>
          ) : undefined
        }
      />

      <div className="stat-grid">
        <StatCard title="Business objects" value={every.length} />
        <StatCard title="With a template" value={held.length} />
        <StatCard title="Waiting" value={every.length - held.length} />
        <StatCard
          title="Last added"
          value={newest ? relTime(newest.bo.template!.uploadedAt) : '—'}
          sub={newest ? `${newest.bo.name}, by ${newest.bo.template!.uploadedBy}` : undefined}
        />
      </div>

      <div className="cloud-toolbar">
        <input
          aria-label="Filter the business objects"
          placeholder="Filter by module or business object…"
          ref={filterBox}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="view-toggle" role="group" aria-label="Show">
          {TABS.map((tab) => (
            <button
              type="button"
              key={tab.id}
              className={cx('view-opt', show === tab.id && 'active')}
              aria-pressed={show === tab.id}
              onClick={() => setShow(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {shown.map(({ module, objects }) => {
        const covered = module.businessObjects.filter((bo) => bo.template !== null).length;
        return (
          <Panel key={module.id}>
            <PanelHeader
              title={module.name}
              intro={
                module.businessObjects.length
                  ? `${covered} of ${plural(module.businessObjects.length, 'business object')} with a template`
                  : 'Nothing collected under this module yet'
              }
              actions={
                admin ? (
                  <div className="rl-actions">
                    <Button size="sm" onClick={() => setNaming({ kind: 'object', module })}>
                      Add business object
                    </Button>
                    <Button size="sm" onClick={() => setNaming({ kind: 'module', module })}>
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      blockedReason={module.businessObjects.length ? 'Delete its business objects first' : undefined}
                      onClick={() => setRemoval({ kind: 'module', module })}
                    >
                      Delete
                    </Button>
                  </div>
                ) : undefined
              }
            />
            {objects.length > 0 && (
              <ul className="dct-grid" aria-label={`${module.name} business objects`}>
                {objects.map((bo, index) => (
                  /* `--i` staggers the reveal: the cards come in along the
                     grid rather than all at once, which is the one moment on
                     this page worth animating. Capped so a long module does
                     not keep somebody waiting for the last card. */
                  <li
                    key={bo.id}
                    aria-label={bo.name}
                    className={cx('dct-card', bo.template ? 'is-held' : 'is-waiting')}
                    style={{ '--i': Math.min(index, 11) } as CSSProperties}
                  >
                    <div className="dct-card-top">
                      <h3 className="dct-name">{bo.name}</h3>
                      <Pill tone={bo.template ? 'success' : 'warning'} dot>
                        {bo.template ? 'Ready' : 'Waiting'}
                      </Pill>
                    </div>

                    {bo.template ? (
                      <div className="dct-file">
                        <span className="dct-file-name mono">{bo.template.fileName}</span>
                        <span className="dct-file-meta">
                          {fileSize(bo.template.size)} · {relTime(bo.template.uploadedAt)} · {bo.template.uploadedBy}
                        </span>
                      </div>
                    ) : (
                      <div className="dct-file is-empty">
                        <span className="dct-file-name">None yet</span>
                        <span className="dct-file-meta">
                          {admin ? 'Add the workbook the customer fills in' : 'An administrator adds it'}
                        </span>
                      </div>
                    )}

                    <div className="dct-card-actions">
                      <Button
                        size="sm"
                        variant={bo.template ? 'primary' : 'default'}
                        blockedReason={blocked(bo)}
                        onClick={() => setOpen({ module, bo })}
                      >
                        {bo.template ? 'Template' : admin ? 'Add template' : 'Template'}
                      </Button>
                      {admin && (
                        <>
                          <Button size="sm" onClick={() => setNaming({ kind: 'object', module, bo })}>
                            Rename
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            blockedReason={undeletable(bo)}
                            onClick={() => setRemoval({ kind: 'object', module, bo })}
                          >
                            Delete
                          </Button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        );
      })}

      {!shown.length && (
        <Panel>
          <div className="empty-note">
            {every.length
              ? 'No business object matches that filter.'
              : admin
                ? 'Nothing is collected yet. Start a module, then add the business objects the customer fills in.'
                : 'Nothing is collected yet. An administrator sets the list up.'}
          </div>
        </Panel>
      )}

      {open && (
        <CollectionTemplateModal
          moduleName={open.module.name}
          bo={open.bo}
          admin={admin}
          onDelete={() => {
            setRemoval({ kind: 'template', module: open.module, bo: open.bo });
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      )}

      {naming && <NameModal naming={naming} onClose={() => setNaming(null)} />}

      {removal && <RemoveModal removal={removal} onConfirm={confirmRemoval} onClose={() => setRemoval(null)} />}
    </div>
  );
}
