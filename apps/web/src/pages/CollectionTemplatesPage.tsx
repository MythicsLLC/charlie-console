/* Data collection templates: the workbook each business object is collected
 * in, and the one place to get the current one.
 *
 * An implementation starts before there is any data. The consultant sends
 * the customer a workbook per business object - one for Worker, one for
 * Organization - and gets it back filled in, which is what later becomes the
 * Customer Data upload inside a workspace. Those workbooks lived in email,
 * so the newest one was whoever's inbox you asked.
 *
 * The tree is the HDL Library's, as far as the business object and no
 * further. It is read from the catalog rather than kept again, so an object
 * added there is an object waiting for a template here. It stops at the
 * object because that is how a template is sent and how it comes back: one
 * workbook for the whole object, with the components under it as its sheets.
 *
 * Which is why this page is a table and not the Library's map. There is no
 * shape to read - no nesting, no sub-components - only a column of objects
 * and whether each has its file. Everything about one object is in the
 * dialog behind its row: what is there, how to get it, and for an
 * administrator how to change it.
 */

import { Button, ConfirmModal, cx, PageHeader, Panel, PanelHeader, StatCard, TableWrap } from '@charlie/ui';
import { useRef, useState } from 'react';

import { useSignedIn } from '../api/auth';
import {
  flattenCollection,
  useCollectionTemplates,
  useCollectionTemplateActions,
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

export function CollectionTemplatesPage() {
  const me = useSignedIn();
  const admin = me.role === 'admin';
  const templates = useCollectionTemplates();
  const { remove } = useCollectionTemplateActions();
  const run = useRun();
  const [open, setOpen] = useState<{ module: CollectionModule; bo: CollectionObject } | null>(null);
  const [deleting, setDeleting] = useState<{ module: CollectionModule; bo: CollectionObject } | null>(null);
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
     rows. A module with nothing left to show is left out altogether, because
     an empty heading reads as a module with no business objects. */
  const shown = modules
    .map((module) => ({
      module,
      objects: module.businessObjects.filter(
        (bo) =>
          (show === 'all' || (show === 'held') === (bo.template !== null)) &&
          (!needle || `${module.name} ${bo.name}`.toLowerCase().includes(needle)),
      ),
    }))
    .filter(({ objects }) => objects.length);

  /** Why a consultant cannot open an object that has nothing yet: the dialog
   *  would have nothing in it and nothing to offer them. */
  const blocked = (bo: CollectionObject) =>
    !admin && bo.template === null ? 'No template yet — an administrator adds it' : undefined;

  return (
    <div className="page">
      <PageHeader
        title="Data collection templates"
        intro={
          admin
            ? 'One workbook per business object, for consultants to send the customer. You add, replace and delete them.'
            : 'One workbook per business object, to send the customer. Download the current one here.'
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
              intro={`${covered} of ${plural(module.businessObjects.length, 'business object')} with a template`}
            />
            <TableWrap label={`${module.name} business objects`}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Business object</th>
                    <th>Template</th>
                    <th>Added</th>
                    <th>
                      <span className="visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {objects.map((bo) => (
                    <tr key={bo.id}>
                      <td>
                        <div className="rl-name">{bo.name}</div>
                        <div className="rl-path dim">
                          {bo.componentCount
                            ? `${plural(bo.componentCount, 'component')} to collect`
                            : 'No components yet'}
                        </div>
                      </td>
                      <td>
                        {bo.template ? (
                          <>
                            <div className="mono">{bo.template.fileName}</div>
                            <div className="rl-path dim">{fileSize(bo.template.size)}</div>
                          </>
                        ) : (
                          <span className="dim">None yet</span>
                        )}
                      </td>
                      <td className="dim">
                        {bo.template ? `${relTime(bo.template.uploadedAt)} · ${bo.template.uploadedBy}` : '—'}
                      </td>
                      <td className="right">
                        <Button
                          size="sm"
                          variant={bo.template ? 'primary' : 'default'}
                          blockedReason={blocked(bo)}
                          onClick={() => setOpen({ module, bo })}
                        >
                          {bo.template ? 'Template' : admin ? 'Add template' : 'Template'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Panel>
        );
      })}

      {!shown.length && (
        <Panel>
          <div className="empty-note">
            {every.length
              ? 'No business object matches that filter.'
              : 'The catalog has no business objects yet. They are added in the HDL Library.'}
          </div>
        </Panel>
      )}

      {open && (
        <CollectionTemplateModal
          moduleName={open.module.name}
          bo={open.bo}
          admin={admin}
          onDelete={() => {
            setDeleting(open);
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      )}

      {deleting && (
        <ConfirmModal
          open
          onOpenChange={(isOpen) => !isOpen && setDeleting(null)}
          title={`Delete the template for ${deleting.bo.name}`}
          confirmLabel="Delete"
          danger
          onConfirm={() =>
            quietly(
              run(
                () => remove.mutateAsync(deleting.bo.id),
                `${deleting.bo.name} has no data collection template now`,
              ).then(() => setDeleting(null)),
            )
          }
        >
          <p>
            <span className="mono">{deleting.bo.template?.fileName}</span> goes out of the library. {deleting.bo.name}{' '}
            stays, waiting for another — and anyone who has already downloaded this one keeps their copy.
          </p>
        </ConfirmModal>
      )}
    </div>
  );
}
