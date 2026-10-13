/* The HDL Library (admin): the catalog as three lists, narrowing left to
 * right - modules, then that module's business objects, then that object's
 * components - with whatever is selected explained underneath.
 *
 * It was one long tree of everything, which meant scrolling past nine modules
 * to reach a component of the tenth. Three lists put each level in its own
 * column, short enough to read and searchable on its own.
 *
 * A component is ready to use once its golden template is uploaded: the
 * template is where its attributes come from, so until there is one there is
 * nothing for a workspace to load. The library says so on every component
 * that lacks one and asks for the file.
 *
 * Attributes themselves are not shown here. They belong to the template that
 * carries them, and a workspace is where anyone looks at them. */

import {
  Button,
  ConfirmModal,
  cx,
  EmptyNote,
  IconButton,
  Modal,
  PageHeader,
  Pill,
  StatePill,
  Switch,
  Tag,
} from '@charlie/ui';
import { useRef, useState, type DragEvent, type FormEvent } from 'react';

import {
  useCatalog,
  useCatalogChange,
  useRules,
  useUploadTemplate,
  type BusinessObject,
  type Component,
  type Module,
  type Rule,
} from '../api/core';
import { plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { quietly, useRun } from '../lib/useRun';

// ------------------------------------------------------------------ dialogs
type Edit =
  | { kind: 'module'; module?: Module }
  | { kind: 'bo'; module: Module; bo?: BusinessObject }
  | { kind: 'component'; bo: BusinessObject; component?: Component; parentId?: number | null };

type Removal =
  { kind: 'module'; module: Module } | { kind: 'bo'; bo: BusinessObject } | { kind: 'component'; component: Component };

function TemplateModal({ component, onClose }: { component: Component; onClose: () => void }) {
  const upload = useUploadTemplate();
  const run = useRun();
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const replacing = component.template !== null;

  function save() {
    if (!file) return;
    quietly(
      run(
        () => upload.mutateAsync({ componentId: component.id, file }),
        // Attributes missing from the file are deleted, so say what changed
        // rather than only how many there now are.
        (saved) => {
          const changed = [
            saved.added.length ? `${saved.added.length} new` : '',
            saved.removed.length ? `${saved.removed.length} removed` : '',
          ].filter(Boolean);
          return `${component.name}: ${plural(saved.attributeCount, 'attribute')}${
            changed.length ? ` (${changed.join(', ')})` : ''
          }`;
        },
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${replacing ? 'Replace' : 'Upload'} golden template — ${component.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!file || upload.isPending} onClick={save}>
            {upload.isPending ? 'Uploading…' : replacing ? 'Replace template' : 'Upload template'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        The .dat Oracle gives for {component.name}. Its METADATA line is where the component&apos;s attributes come
        from, so uploading it is what makes the component ready to use.
      </p>
      <div className="hdl-action-row">
        <Button onClick={() => picker.current?.click()}>Choose file</Button>
        <span className={cx('dim', file && 'mono')}>{file ? file.name : 'No file chosen'}</span>
      </div>
      <input
        ref={picker}
        type="file"
        accept=".dat,text/plain"
        hidden
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      {replacing && (
        <p className="field-hint hint-gap">
          Replaces {component.template?.fileName}. An attribute the new file does not name is removed from the
          component.
        </p>
      )}
    </Modal>
  );
}

function EditModal({ edit, onClose }: { edit: Edit; onClose: () => void }) {
  const change = useCatalogChange();
  const run = useRun();
  const existing = edit.kind === 'module' ? edit.module : edit.kind === 'bo' ? edit.bo : edit.component;
  const [name, setName] = useState(existing?.name ?? '');
  const [mandatory, setMandatory] = useState(edit.kind === 'component' ? (edit.component?.mandatory ?? true) : true);
  const noun = edit.kind === 'bo' ? 'business object' : edit.kind;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const body: Record<string, unknown> = { name: name.trim() };
    if (edit.kind === 'component') {
      body.mandatory = mandatory;
      if (!existing) body.parentId = edit.parentId ?? null;
    }
    const path = existing
      ? edit.kind === 'module'
        ? `/api/catalog/modules/${existing.id}`
        : edit.kind === 'bo'
          ? `/api/catalog/business-objects/${existing.id}`
          : `/api/catalog/components/${existing.id}`
      : edit.kind === 'module'
        ? '/api/catalog/modules'
        : edit.kind === 'bo'
          ? `/api/catalog/modules/${edit.module.id}/business-objects`
          : `/api/catalog/business-objects/${edit.bo.id}/components`;
    quietly(
      run(
        () => change.mutateAsync({ path, method: existing ? 'PATCH' : 'POST', body }),
        `${existing ? 'Saved' : 'Added'} ${name.trim()}`,
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${existing ? 'Edit' : 'New'} ${noun}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim() || change.isPending} onClick={() => submit()}>
            {existing ? 'Save' : `Add ${noun}`}
          </Button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field full">
          <label htmlFor="cat_name">{noun.charAt(0).toUpperCase() + noun.slice(1)} name</label>
          <input id="cat_name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        {edit.kind === 'component' && (
          <div className="form-field full">
            <label htmlFor="cat_mandatory">Cloud upload</label>
            <div id="cat_mandatory">
              <Switch checked={mandatory} onChange={setMandatory} label="Mandatory" />
            </div>
            <span className="field-hint">
              {mandatory
                ? "Counted in its business object's validated indicator in the workspace sidebar. Never blocks cloud upload."
                : "Not counted in its business object's validated indicator in the workspace sidebar."}
            </span>
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------- drag
type Kind = 'module' | 'bo' | 'component';
type DragItem = { kind: Kind; id: number; parent: number };
type Zone = 'before' | 'after' | 'nest';

function zoneOf(event: DragEvent<HTMLElement>, allowNest: boolean): Zone {
  const rect = event.currentTarget.getBoundingClientRect();
  const y = event.clientY - rect.top;
  if (allowNest && y > rect.height * 0.3 && y < rect.height * 0.7) return 'nest';
  return y < rect.height / 2 ? 'before' : 'after';
}

/** Move `id` to sit before/after `target` in `ids`. */
function moved(ids: number[], id: number, target: number, zone: 'before' | 'after'): number[] {
  const rest = ids.filter((x) => x !== id);
  const at = rest.indexOf(target) + (zone === 'after' ? 1 : 0);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

// -------------------------------------------------------------- the catalog
/** A component is ready once its golden template is in: the template is where
 *  its attributes come from, so without one there is nothing to load. */
const isReady = (c: Component): boolean => c.template !== null;

/** Components in tree order - a parent, then what nests under it - with the
 *  depth to indent by, so nesting survives being shown as one flat list. */
function inOrder(components: Component[], parent: number | null = null, depth = 0): [Component, number][] {
  return components
    .filter((c) => c.parentId === parent)
    .flatMap((c) => [[c, depth] as [Component, number], ...inOrder(components, c.id, depth + 1)]);
}

const hit = (name: string, needle: string): boolean =>
  !needle || name.toLowerCase().includes(needle.trim().toLowerCase());

function usage(c: Component): string {
  return [c.workspaceCount && plural(c.workspaceCount, 'workspace'), c.ruleCount && plural(c.ruleCount, 'rule')]
    .filter(Boolean)
    .join(' · ');
}

// --------------------------------------------------------------- the panels
function Column({
  step,
  title,
  count,
  search,
  onSearch,
  onAdd,
  addLabel,
  children,
}: {
  step: number;
  title: string;
  count: number;
  search: string;
  onSearch: (value: string) => void;
  onAdd?: () => void;
  addLabel: string;
  children: React.ReactNode;
}) {
  const id = `lib_search_${step}`;
  return (
    <section className="lib-column" aria-label={title}>
      <header className="lib-column-head">
        <h2>
          <span className="lib-step">{step}.</span> {title}
        </h2>
        <span className="lib-count">{count}</span>
        {onAdd && (
          <IconButton className="icon-btn-sm" label={addLabel} onClick={onAdd}>
            +
          </IconButton>
        )}
      </header>
      <label className="visually-hidden" htmlFor={id}>
        {`Search ${title.toLowerCase()}`}
      </label>
      <input
        id={id}
        className="lib-search"
        type="search"
        value={search}
        placeholder={`Search ${title.toLowerCase()}…`}
        onChange={(e) => onSearch(e.target.value)}
      />
      <div className="lib-list">{children}</div>
    </section>
  );
}

export function HdlLibraryPage() {
  const catalog = useCatalog();
  const rules = useRules();
  const change = useCatalogChange();
  const run = useRun();
  const [chosen, setChosen] = useState<{ module?: number; bo?: number; component?: number }>({});
  const [find, setFind] = useState({ module: '', bo: '', component: '' });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [template, setTemplate] = useState<Component | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const drag = useRef<DragItem | null>(null);
  const [dropMark, setDropMark] = useState<{ key: string; zone: Zone } | null>(null);

  if (!catalog.data) return <PageState error={catalog.error} />;
  const modules = catalog.data;

  // The selection, resolved against the catalog as it stands: a module that
  // was deleted under us simply is not selected any more.
  const module = modules.find((m) => m.id === chosen.module) ?? null;
  const bo = module?.businessObjects.find((b) => b.id === chosen.bo) ?? null;
  const component = bo?.components.find((c) => c.id === chosen.component) ?? null;

  const components = (m: Module): number => m.businessObjects.reduce((n, b) => n + b.components.length, 0);
  const total = modules.reduce((n, m) => n + components(m), 0);
  const ready = modules.reduce(
    (n, m) => n + m.businessObjects.reduce((k, b) => k + b.components.filter(isReady).length, 0),
    0,
  );

  const send = (path: string, method: 'PUT' | 'PATCH', body: unknown) =>
    quietly(run(() => change.mutateAsync({ path, method, body })));

  // Reordering happens inside one list, among things with the same parent;
  // a component may also be dropped onto another to nest under it.
  function allow(target: DragItem): boolean {
    const item = drag.current;
    return !!item && item.kind === target.kind && item.id !== target.id && item.parent === target.parent;
  }

  const dropProps = (target: DragItem, siblings: number[], path: string) => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!allow(target)) return;
      e.preventDefault();
      setDropMark({ key: `${target.kind}${target.id}`, zone: zoneOf(e, target.kind === 'component') });
    },
    onDragLeave: () => setDropMark((mark) => (mark?.key === `${target.kind}${target.id}` ? null : mark)),
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const item = drag.current;
      setDropMark(null);
      if (!item || !allow(target)) return;
      e.preventDefault();
      const zone = zoneOf(e, target.kind === 'component');
      if (zone === 'nest') send(`/api/catalog/components/${item.id}`, 'PATCH', { parentId: target.id });
      else send(path, 'PUT', { ids: moved(siblings, item.id, target.id, zone) });
    },
  });

  const markOf = (kind: Kind, id: number) =>
    dropMark?.key === `${kind}${id}`
      ? dropMark.zone === 'nest'
        ? 'drop-nest'
        : dropMark.zone === 'after'
          ? 'drop-after'
          : 'drop-before'
      : undefined;

  const handle = (item: DragItem, title: string) => (
    <span
      className="drag-handle"
      draggable
      title={title}
      aria-hidden="true"
      onDragStart={(e) => {
        drag.current = item;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(item.id));
      }}
      onDragEnd={() => {
        drag.current = null;
        setDropMark(null);
      }}
    >
      ⠿
    </span>
  );

  return (
    <div className="page">
      <PageHeader
        title="HDL Library"
        intro={
          <>
            The Oracle HCM structures every workspace loads: modules, their business objects, and the components under
            them. A component is ready to use once its golden template is in.{' '}
            <b>
              {ready} of {total}
            </b>{' '}
            ready.
          </>
        }
        actions={
          <Button variant="primary" onClick={() => setEdit({ kind: 'module' })}>
            + New module
          </Button>
        }
      />

      <div className="lib-columns">
        <Column
          step={1}
          title="Modules"
          count={modules.length}
          search={find.module}
          onSearch={(v) => setFind({ ...find, module: v })}
          onAdd={() => setEdit({ kind: 'module' })}
          addLabel="New module"
        >
          {modules
            .filter((m) => hit(m.name, find.module))
            .map((m) => (
              <div
                key={m.id}
                className={cx('lib-row', m.id === module?.id && 'active', markOf('module', m.id))}
                {...dropProps(
                  { kind: 'module', id: m.id, parent: 0 },
                  modules.map((x) => x.id),
                  '/api/catalog/modules/order',
                )}
                onClick={() => setChosen({ module: m.id })}
                onKeyDown={(e) => e.key === 'Enter' && setChosen({ module: m.id })}
                role="button"
                tabIndex={0}
              >
                {handle({ kind: 'module', id: m.id, parent: 0 }, 'Drag to reorder')}
                <span className="lib-row-name">{m.name}</span>
                <span className="lib-row-count">{m.businessObjects.length}</span>
              </div>
            ))}
          {!modules.length && <EmptyNote>No modules yet.</EmptyNote>}
        </Column>

        <Column
          step={2}
          title="Business objects"
          count={module?.businessObjects.length ?? 0}
          search={find.bo}
          onSearch={(v) => setFind({ ...find, bo: v })}
          onAdd={module ? () => setEdit({ kind: 'bo', module }) : undefined}
          addLabel="New business object"
        >
          {module ? (
            module.businessObjects
              .filter((b) => hit(b.name, find.bo))
              .map((b) => (
                <div
                  key={b.id}
                  className={cx('lib-row', b.id === bo?.id && 'active', markOf('bo', b.id))}
                  {...dropProps(
                    { kind: 'bo', id: b.id, parent: module.id },
                    module.businessObjects.map((x) => x.id),
                    `/api/catalog/modules/${module.id}/business-objects/order`,
                  )}
                  onClick={() => setChosen({ module: module.id, bo: b.id })}
                  onKeyDown={(e) => e.key === 'Enter' && setChosen({ module: module.id, bo: b.id })}
                  role="button"
                  tabIndex={0}
                >
                  {handle({ kind: 'bo', id: b.id, parent: module.id }, 'Drag to reorder')}
                  <span className="lib-row-name">{b.name}</span>
                  <span className="lib-row-count">{b.components.length}</span>
                </div>
              ))
          ) : (
            <EmptyNote>Choose a module.</EmptyNote>
          )}
        </Column>

        <Column
          step={3}
          title="Components"
          count={bo?.components.length ?? 0}
          search={find.component}
          onSearch={(v) => setFind({ ...find, component: v })}
          onAdd={bo ? () => setEdit({ kind: 'component', bo }) : undefined}
          addLabel="New component"
        >
          {bo ? (
            inOrder(bo.components)
              .filter(([c]) => hit(c.name, find.component))
              .map(([c, depth]) => (
                <div
                  key={c.id}
                  className={cx('lib-row', c.id === component?.id && 'active', markOf('component', c.id))}
                  data-depth={depth}
                  {...dropProps(
                    { kind: 'component', id: c.id, parent: c.parentId ?? 0 },
                    bo.components.map((x) => x.id),
                    `/api/catalog/business-objects/${bo.id}/components/order`,
                  )}
                  onClick={() => setChosen({ module: module?.id, bo: bo.id, component: c.id })}
                  onKeyDown={(e) => e.key === 'Enter' && setChosen({ module: module?.id, bo: bo.id, component: c.id })}
                  role="button"
                  tabIndex={0}
                >
                  {handle({ kind: 'component', id: c.id, parent: c.parentId ?? 0 }, 'Drag to reorder or nest')}
                  <span className="lib-row-name">{c.name}</span>
                  <StatePill label={isReady(c) ? 'Ready to use' : 'Template needed'} />
                </div>
              ))
          ) : (
            <EmptyNote>Choose a business object.</EmptyNote>
          )}
        </Column>
      </div>

      <Detail
        module={module}
        bo={bo}
        component={component}
        rules={rules.data ?? []}
        onChoose={setChosen}
        onEdit={setEdit}
        onTemplate={setTemplate}
        onRemove={setRemoval}
      />

      {edit && <EditModal edit={edit} onClose={() => setEdit(null)} />}
      {template && <TemplateModal component={template} onClose={() => setTemplate(null)} />}
      {removal && <RemoveModal removal={removal} onClose={() => setRemoval(null)} />}
    </div>
  );
}

function RemoveModal({ removal, onClose }: { removal: Removal; onClose: () => void }) {
  const change = useCatalogChange();
  const run = useRun();
  const thing = removal.kind === 'module' ? removal.module : removal.kind === 'bo' ? removal.bo : removal.component;
  const path =
    removal.kind === 'module'
      ? `/api/catalog/modules/${thing.id}`
      : removal.kind === 'bo'
        ? `/api/catalog/business-objects/${thing.id}`
        : `/api/catalog/components/${thing.id}`;
  return (
    <ConfirmModal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Delete ${thing.name}`}
      confirmLabel="Delete"
      danger
      onConfirm={() =>
        quietly(
          run(() => change.mutateAsync({ path, method: 'DELETE', body: undefined }), `Deleted ${thing.name}`).then(
            onClose,
          ),
        )
      }
    >
      Delete <b>{thing.name}</b>? Anything under it has to be deleted first.
    </ConfirmModal>
  );
}

/** What is selected, explained: the information it was created with, what is
 *  under it, and - for a component - its template and the rules written
 *  against it. Nothing is collected here that was not collected already. */
function Detail({
  module,
  bo,
  component,
  rules,
  onChoose,
  onEdit,
  onTemplate,
  onRemove,
}: {
  module: Module | null;
  bo: BusinessObject | null;
  component: Component | null;
  rules: Rule[];
  onChoose: (next: { module?: number; bo?: number; component?: number }) => void;
  onEdit: (edit: Edit) => void;
  onTemplate: (component: Component) => void;
  onRemove: (removal: Removal) => void;
}) {
  if (!module) {
    return (
      <div className="lib-detail is-empty">
        <EmptyNote>Choose a module to see what is in it.</EmptyNote>
      </div>
    );
  }

  const trail = [module.name, bo?.name, component?.name].filter(Boolean).join(' › ');
  const title = component?.name ?? bo?.name ?? module.name;
  const mine = component ? rules.filter((r) => r.componentId === component.id) : [];

  return (
    <div className="lib-detail">
      <header className="lib-detail-head">
        <div>
          <div className="lib-detail-trail">{trail}</div>
          <h2>
            {title}
            {component && <StatePill label={isReady(component) ? 'Ready to use' : 'Template needed'} />}
            {component && !component.mandatory && <Pill>Optional</Pill>}
          </h2>
        </div>
        <div className="row-actions">
          {component && (
            <Button variant={isReady(component) ? 'default' : 'primary'} onClick={() => onTemplate(component)}>
              {isReady(component) ? 'Replace template' : 'Upload golden template'}
            </Button>
          )}
          <Button
            onClick={() =>
              component && bo
                ? onEdit({ kind: 'component', bo, component })
                : bo
                  ? onEdit({ kind: 'bo', module, bo })
                  : onEdit({ kind: 'module', module })
            }
          >
            Edit
          </Button>
          <Button
            variant="danger"
            onClick={() =>
              component
                ? onRemove({ kind: 'component', component })
                : bo
                  ? onRemove({ kind: 'bo', bo })
                  : onRemove({ kind: 'module', module })
            }
          >
            Delete
          </Button>
        </div>
      </header>

      {component ? (
        <div className="lib-detail-body">
          <section className="lib-facts" aria-label={`${component.name} details`}>
            <Fact label="Cloud upload" value={component.mandatory ? 'Mandatory' : 'Optional'} />
            <Fact
              label="Golden template"
              value={
                component.template ? (
                  <>
                    <span className="mono">{component.template.fileName}</span>
                    <span className="dim">
                      {' '}
                      · {plural(component.template.attributeCount, 'attribute')} ·{' '}
                      {relTime(component.template.uploadedAt)}
                    </span>
                  </>
                ) : (
                  <span className="dim">Not uploaded yet</span>
                )
              }
            />
            <Fact label="Used in" value={usage(component) || <span className="dim">Nowhere yet</span>} />
          </section>
          {!isReady(component) && (
            <p className="field-hint">
              A component&apos;s attributes come from its golden template, so there is nothing for a workspace to load
              until the file is in.
            </p>
          )}
          <section aria-label={`Rules for ${component.name}`}>
            <h3 className="lib-sub">Rules {mine.length > 0 && <Tag>{mine.length}</Tag>}</h3>
            {mine.length ? (
              <div className="row-list">
                {mine.map((r) => (
                  <div className="row-item" key={r.id}>
                    <div className="row-main">
                      <div>
                        <div className="row-title">
                          {r.name}
                          {r.severity === 'warning' && <Tag>warning</Tag>}
                          {!r.includeInDat && <Tag>not in .dat</Tag>}
                        </div>
                        <div className="row-meta">{r.description || 'No description'}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyNote>No rules written for this component.</EmptyNote>
            )}
          </section>
        </div>
      ) : (
        <div className="lib-detail-body">
          <Under
            items={
              bo
                ? bo.components.map((c) => ({
                    id: c.id,
                    name: c.name,
                    note: isReady(c) ? 'Ready to use' : 'Template needed',
                    ready: isReady(c),
                    go: () => onChoose({ module: module.id, bo: bo.id, component: c.id }),
                  }))
                : module.businessObjects.map((b) => ({
                    id: b.id,
                    name: b.name,
                    note: plural(b.components.length, 'component'),
                    ready: true,
                    go: () => onChoose({ module: module.id, bo: b.id }),
                  }))
            }
            // Named for what it is under: the columns above carry the
            // plain names, and two regions called "Components" is one for a
            // screen reader to tell apart and nobody else.
            label={bo ? 'Components' : 'Business objects'}
            under={bo ? bo.name : module.name}
            add={() => (bo ? onEdit({ kind: 'component', bo }) : onEdit({ kind: 'bo', module }))}
          />
        </div>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="lib-fact">
      <span className="lib-fact-label">{label}</span>
      <span className="lib-fact-value">{value}</span>
    </div>
  );
}

function Under({
  items,
  label,
  under,
  add,
}: {
  items: { id: number; name: string; note: string; ready: boolean; go: () => void }[];
  label: string;
  under: string;
  add: () => void;
}) {
  return (
    <section aria-label={`${label} of ${under}`}>
      <h3 className="lib-sub">
        {label} <Tag>{items.length}</Tag>
      </h3>
      {items.length ? (
        <div className="row-list">
          {items.map((item) => (
            <div className="row-item" key={item.id}>
              <div className="row-main">
                <div>
                  <div className="row-title">{item.name}</div>
                  <div className={cx('row-meta', !item.ready && 'review-note')}>{item.note}</div>
                </div>
              </div>
              <div className="row-actions">
                <Button size="sm" onClick={item.go}>
                  Open
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyNote action={<Button onClick={add}>+ Add</Button>}>Nothing here yet.</EmptyNote>
      )}
    </section>
  );
}
