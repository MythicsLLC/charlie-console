/* The HDL Library (admin): the catalog as three lists, narrowing left to
 * right - modules, then that module's business objects, then that object's
 * components - with whatever is selected explained underneath.
 *
 * It was one long tree of everything, which meant scrolling past nine modules
 * to reach a component of the tenth. Three lists put each level in its own
 * column, short enough to read and searchable on its own.
 *
 * A component is ready to use once its template is uploaded: the
 * template is where its attributes come from, so until there is one there is
 * nothing for a workspace to load. The library says so on every component
 * that lacks one and asks for the file.
 *
 * Attributes themselves are not shown here. They belong to the template that
 * carries them, and a workspace is where anyone looks at them. Nor are rules:
 * they are written and read in the Rule Library, and this page is the
 * structures they are written against.
 *
 * Rearranging is drag and drop (@hello-pangea/dnd), and every move lands on
 * one of the three lists themselves - there is no separate shelf of targets
 * to aim at:
 *
 *   - up or down inside a list reorders it, and the list opens a gap where
 *     the row will land;
 *   - a component dropped onto another component becomes a sub-component of
 *     it, and the row it would nest under says so;
 *   - a business object dropped onto a module row moves into that module;
 *   - a component dropped onto a business object row moves into that object,
 *     and dropping it onto the object it is already in takes it back out of
 *     its parent to the top level.
 *
 * Each row is therefore its own drop target, of the kind one level up from
 * it, and lights up only while a row of that kind is being dragged. */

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
import { DragDropContext, Draggable, Droppable, type DraggableProvided, type DropResult } from '@hello-pangea/dnd';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import {
  hasTemplate,
  useCatalog,
  useCatalogChange,
  useUploadTemplate,
  useWorkspaces,
  type BusinessObject,
  type Component,
  type Module,
} from '../api/core';
import { plural, relTime } from '../lib/format';
import { PageState } from '../lib/Loading';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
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
      title={`${replacing ? 'Replace' : 'Upload'} template — ${component.name}`}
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
  // A new component starts optional; an existing one keeps what it has.
  const [mandatory, setMandatory] = useState(edit.kind === 'component' ? (edit.component?.mandatory ?? false) : false);
  const noun = edit.kind === 'bo' ? 'business object' : edit.kind;

  /** Where this one lives: the thing itself when it exists, the list it
   *  joins when it does not. */
  const pathOf = (): string =>
    existing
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

  const body = (values: { name: string; mandatory: boolean }): Record<string, unknown> => {
    const out: Record<string, unknown> = { name: values.name.trim() };
    if (edit.kind === 'component') {
      out.mandatory = values.mandatory;
      if (!existing) out.parentId = edit.parentId ?? null;
    }
    return out;
  };

  /* Renaming a thing in the catalog, or saying whether a component is
     mandatory, is an edit to something that exists and is undone by editing
     it again. It writes itself; adding one is still a button, because there
     is nothing to rename until it is there. */
  const auto = useAutosave({
    initial: { name: existing?.name ?? '', mandatory },
    can: (values: { name: string; mandatory: boolean }) => (values.name.trim() ? '' : `a ${noun} needs a name`),
    save: (values: { name: string; mandatory: boolean }) =>
      change.mutateAsync({ path: pathOf(), method: 'PATCH', body: body(values) }),
  });
  const keep = (next: Partial<{ name: string; mandatory: boolean }> = {}) => {
    if (existing) auto.flush({ name, mandatory, ...next });
  };

  function close() {
    keep();
    onClose();
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    quietly(
      run(
        () => change.mutateAsync({ path: pathOf(), method: 'POST', body: body({ name, mandatory }) }),
        `Added ${name.trim()}`,
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={`${existing ? 'Edit' : 'New'} ${noun}`}
      footLeft={existing ? <SaveLine state={auto.state} idle="Saves as you leave the box" /> : undefined}
      foot={
        <>
          <Button onClick={close}>{existing ? 'Close' : 'Cancel'}</Button>
          {!existing && (
            <Button variant="primary" disabled={!name.trim() || change.isPending} onClick={() => submit()}>
              {`Add ${noun}`}
            </Button>
          )}
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        <div className="form-field full">
          <label htmlFor="cat_name">{noun.charAt(0).toUpperCase() + noun.slice(1)} name</label>
          <input id="cat_name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => keep()} autoFocus />
        </div>
        {edit.kind === 'component' && (
          <div className="form-field full">
            <label htmlFor="cat_mandatory">Mandatory</label>
            <div id="cat_mandatory">
              <Switch
                checked={mandatory}
                onChange={(value) => {
                  setMandatory(value);
                  keep({ mandatory: value }); // a switch is thrown, not left
                }}
                label="Mandatory"
              />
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

// ----------------------------------------------------------------- dragging
type Kind = 'module' | 'bo' | 'component';

/** One drag type per level, so a row can only be dropped where its own kind
 *  belongs: the library ignores a zone whose type is not the one being
 *  dragged, which is what keeps a component out of the module list. */
const TYPE: Record<Kind, string> = { module: 'MODULE', bo: 'BO', component: 'COMPONENT' };

/** The lists themselves. Their ids never change, so they are registered once
 *  and measured the same way on every drag. */
const LIST: Record<Kind, string> = { module: 'list:module', bo: 'list:bo', component: 'list:component' };

const tag = (kind: Kind, id: number): string => `${kind}:${id}`;

function untag(value: string): { kind: Kind; id: number } {
  const [kind, id] = value.split(':');
  return { kind: kind as Kind, id: Number(id) };
}

/** `ids` with the one at `from` moved to `to`. */
function moved(ids: number[], from: number, to: number): number[] {
  const next = [...ids];
  const [id] = next.splice(from, 1);
  if (id === undefined) return ids; // nothing at `from`: the list moved under us
  next.splice(to, 0, id);
  return next;
}

// -------------------------------------------------------------- the catalog
/** A component is ready once its template is in: the template is where its
 *  attributes come from, so without one there is nothing to load - and no
 *  workspace will take it, which is the same predicate (`api/core`). */
const isReady = hasTemplate;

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
  drop,
  takes,
  children,
}: {
  step: number;
  title: string;
  count: number;
  search: string;
  onSearch: (value: string) => void;
  onAdd?: () => void;
  addLabel: string;
  /** The list this column is, as a drop target: its id, the kind it takes,
   *  and whether a row dropped onto another row means something. */
  drop: { id: string; type: string; combine?: boolean };
  /** The kind of row that can be dropped onto this column's rows, if any:
   *  it is what lights them up while such a row is being dragged. */
  takes?: Kind;
  children: React.ReactNode;
}) {
  const id = `lib_search_${step}`;
  return (
    <section className="lib-column" data-takes={takes} aria-label={title}>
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
      <Droppable droppableId={drop.id} type={drop.type} isCombineEnabled={drop.combine}>
        {(provided, snapshot) => (
          <div
            ref={provided.innerRef}
            {...provided.droppableProps}
            className={cx('lib-list', snapshot.isDraggingOver && 'is-dropping')}
          >
            {children}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
      {search && <span className="lib-filtered">Showing matches only — clear the search to rearrange this list.</span>}
    </section>
  );
}

/** A row as a drop target for the level below it: a module row takes a
 *  business object, a business object row takes a component. It is inside
 *  the row rather than beside it, so the thing you aim at is the thing it
 *  moves into. */
function RowDrop({ id, type, children }: { id: string; type: string; children: React.ReactNode }) {
  return (
    <Droppable droppableId={id} type={type}>
      {(provided, snapshot) => (
        <div
          ref={provided.innerRef}
          {...provided.droppableProps}
          className={cx('lib-row-drop', snapshot.isDraggingOver && 'is-over')}
        >
          {children}
          {/* The library insists on a placeholder in every target; a row is
              a target and not a list, so it is given nowhere to show. */}
          <span className="lib-drop-sink">{provided.placeholder}</span>
        </div>
      )}
    </Droppable>
  );
}

/** The handle. Dragging starts here and not on the row, so a row is still
 *  something you click to select. */
function Handle({ provided, title }: { provided: DraggableProvided; title: string }) {
  return (
    <span className="drag-handle" {...provided.dragHandleProps} title={title} aria-label={title}>
      ⠿
    </span>
  );
}

export function HdlLibraryPage() {
  const catalog = useCatalog();
  const change = useCatalogChange();
  const run = useRun();
  const [chosen, setChosen] = useState<{ module?: number; bo?: number; component?: number }>({});
  const [find, setFind] = useState({ module: '', bo: '', component: '' });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [template, setTemplate] = useState<Component | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [dragging, setDragging] = useState<Kind | null>(null);
  // The components whose sub-components are folded away.
  const [folded, setFolded] = useState<Set<number>>(new Set());

  if (!catalog.data) return <PageState error={catalog.error} />;
  const modules = catalog.data;

  // The selection, resolved against the catalog as it stands: a module that
  // was deleted under us simply is not selected any more.
  const module = modules.find((m) => m.id === chosen.module) ?? null;
  const bo = module?.businessObjects.find((b) => b.id === chosen.bo) ?? null;
  const component = bo?.components.find((c) => c.id === chosen.component) ?? null;
  const flat = bo ? inOrder(bo.components) : [];

  // Folding. How many sub-components each component has is what says whether
  // it has a fold control at all, and a fold is ignored while the list is
  // searched: a match nested under a folded row would have nowhere to appear.
  const kids = new Map<number, number>();
  for (const c of bo?.components ?? []) {
    if (c.parentId !== null) kids.set(c.parentId, (kids.get(c.parentId) ?? 0) + 1);
  }
  const isFolded = (id: number): boolean => !find.component && folded.has(id);
  const hidden = new Set<number>();
  for (const [c] of flat) {
    if (isFolded(c.id)) for (const [k] of inOrder(bo?.components ?? [], c.id)) hidden.add(k.id);
  }
  const shown = flat.filter(([c]) => !hidden.has(c.id));

  const toggleFold = (id: number) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const unfold = (id: number) =>
    setFolded((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  /** The order a visible list stands for: a folded component brings the rows
   *  it is hiding with it, because the route wants every sibling once. */
  const withHidden = (ids: number[]): number[] =>
    ids.flatMap((id) => (isFolded(id) ? [id, ...inOrder(bo?.components ?? [], id).map(([k]) => k.id)] : [id]));

  const components = (m: Module): number => m.businessObjects.reduce((n, b) => n + b.components.length, 0);
  const total = modules.reduce((n, m) => n + components(m), 0);
  const ready = modules.reduce(
    (n, m) => n + m.businessObjects.reduce((k, b) => k + b.components.filter(isReady).length, 0),
    0,
  );

  const send = (path: string, method: 'PUT' | 'PATCH', body: unknown, said?: string) =>
    quietly(run(() => change.mutateAsync({ path, method, body }), said));

  const nameOf = (kind: Kind, id: number): string => {
    const all =
      kind === 'module'
        ? modules
        : kind === 'bo'
          ? modules.flatMap((m) => m.businessObjects)
          : modules.flatMap((m) => m.businessObjects).flatMap((b) => b.components);
    return all.find((x) => x.id === id)?.name ?? 'it';
  };

  // Every list's order, as the ids the reorder route wants. The components
  // are in the order they are shown - the flat tree, less whatever a fold is
  // hiding - because that is the order the drop happened in; a child's
  // position still only counts among its own siblings, which is what the list
  // does with it. The hidden rows go back in before the order is sent.
  const order: Record<Kind, { path: string; ids: number[] }> = {
    module: { path: '/api/catalog/modules/order', ids: modules.map((m) => m.id) },
    bo: {
      path: `/api/catalog/modules/${module?.id}/business-objects/order`,
      ids: (module?.businessObjects ?? []).map((b) => b.id),
    },
    component: {
      path: `/api/catalog/business-objects/${bo?.id}/components/order`,
      ids: shown.map(([c]) => c.id),
    },
  };

  function onDragEnd(result: DropResult) {
    setDragging(null);
    const item = untag(result.draggableId);

    // Dropped onto another row rather than between two. Only a component
    // nests, and the row it landed on becomes its parent.
    if (result.combine) {
      const parent = untag(result.combine.draggableId);
      if (item.kind !== 'component') return;
      // Its new parent opens, so the row it just became part of is not
      // dropped into a fold and out of sight.
      unfold(parent.id);
      send(
        `/api/catalog/components/${item.id}`,
        'PATCH',
        { parentId: parent.id },
        `${nameOf('component', item.id)} is now a sub-component of ${nameOf('component', parent.id)}`,
      );
      return;
    }

    const to = result.destination;
    if (!to) return;
    if (to.droppableId === LIST[item.kind]) {
      if (to.index === result.source.index) return;
      const list = order[item.kind];
      const ids = moved(list.ids, result.source.index, to.index);
      send(list.path, 'PUT', { ids: item.kind === 'component' ? withHidden(ids) : ids });
      return;
    }
    const [where, which] = to.droppableId.split(':');
    const id = Number(which);
    if (where === 'module' && item.kind === 'bo') {
      if (id === module?.id) return;
      send(
        `/api/catalog/business-objects/${item.id}`,
        'PATCH',
        { moduleId: id },
        `Moved ${nameOf('bo', item.id)} into ${nameOf('module', id)}`,
      );
      setChosen({ module: id, bo: item.id });
    } else if (where === 'bo' && item.kind === 'component') {
      // Onto the business object it is already in: it leaves its parent and
      // goes back to the top level of that object.
      if (id === bo?.id) {
        send(
          `/api/catalog/components/${item.id}`,
          'PATCH',
          { parentId: null },
          `${nameOf('component', item.id)} is no longer a sub-component`,
        );
        return;
      }
      send(
        `/api/catalog/components/${item.id}`,
        'PATCH',
        { businessObjectId: id },
        `Moved ${nameOf('component', item.id)} into ${nameOf('bo', id)}`,
      );
      // Follow it, so it is still on the screen after it moves.
      const home = modules.find((m) => m.businessObjects.some((b) => b.id === id));
      setChosen({ module: home?.id, bo: id, component: item.id });
    }
  }

  return (
    <div className="page">
      <PageHeader
        title="HDL Library"
        intro={
          <>
            The Oracle HCM structures every workspace loads: modules, their business objects, and the components under
            them. A component is ready to use once its template is in.{' '}
            <b>
              {ready} of {total}
            </b>{' '}
            ready.
          </>
        }
      />

      <DragDropContext onDragStart={(start) => setDragging(untag(start.draggableId).kind)} onDragEnd={onDragEnd}>
        <div className="lib-columns" data-dragging={dragging ?? 'none'}>
          <Column
            step={1}
            title="Modules"
            count={modules.length}
            search={find.module}
            onSearch={(v) => setFind({ ...find, module: v })}
            onAdd={() => setEdit({ kind: 'module' })}
            addLabel="New module"
            drop={{ id: LIST.module, type: TYPE.module }}
            takes="bo"
          >
            {modules
              .filter((m) => hit(m.name, find.module))
              .map((m, index) => (
                <Draggable key={m.id} draggableId={tag('module', m.id)} index={index} isDragDisabled={!!find.module}>
                  {(provided, snapshot) => (
                    <div
                      ref={provided.innerRef}
                      {...provided.draggableProps}
                      className={cx('lib-row', m.id === module?.id && 'active', snapshot.isDragging && 'is-dragging')}
                      onClick={() => setChosen({ module: m.id })}
                      onKeyDown={(e) => e.key === 'Enter' && setChosen({ module: m.id })}
                      role="button"
                      tabIndex={0}
                    >
                      <RowDrop id={`module:${m.id}`} type={TYPE.bo}>
                        <Handle provided={provided} title={`Drag ${m.name} to reorder the modules`} />
                        <span className="lib-row-name">{m.name}</span>
                        <span className="lib-row-count">{m.businessObjects.length}</span>
                      </RowDrop>
                    </div>
                  )}
                </Draggable>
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
            drop={{ id: LIST.bo, type: TYPE.bo }}
            takes="component"
          >
            {module ? (
              module.businessObjects
                .filter((b) => hit(b.name, find.bo))
                .map((b, index) => (
                  <Draggable key={b.id} draggableId={tag('bo', b.id)} index={index} isDragDisabled={!!find.bo}>
                    {(provided, snapshot) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.draggableProps}
                        className={cx('lib-row', b.id === bo?.id && 'active', snapshot.isDragging && 'is-dragging')}
                        onClick={() => setChosen({ module: module.id, bo: b.id })}
                        onKeyDown={(e) => e.key === 'Enter' && setChosen({ module: module.id, bo: b.id })}
                        role="button"
                        tabIndex={0}
                      >
                        <RowDrop id={`bo:${b.id}`} type={TYPE.component}>
                          <Handle
                            provided={provided}
                            title={`Drag ${b.name} to reorder it, or onto a module to move it there`}
                          />
                          <span className="lib-row-name">{b.name}</span>
                          <span className="lib-row-count">{b.components.length}</span>
                        </RowDrop>
                      </div>
                    )}
                  </Draggable>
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
            drop={{ id: LIST.component, type: TYPE.component, combine: true }}
          >
            {bo ? (
              shown
                .filter(([c]) => hit(c.name, find.component))
                .map(([c, depth], index) => (
                  <Draggable
                    key={c.id}
                    draggableId={tag('component', c.id)}
                    index={index}
                    isDragDisabled={!!find.component}
                  >
                    {(provided, snapshot) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.draggableProps}
                        className={cx(
                          'lib-row',
                          depth > 0 && 'is-nested',
                          c.id === component?.id && 'active',
                          snapshot.isDragging && 'is-dragging',
                          snapshot.combineTargetFor && 'is-nesting',
                        )}
                        data-depth={depth}
                        onClick={() => setChosen({ module: module?.id, bo: bo.id, component: c.id })}
                        onKeyDown={(e) =>
                          e.key === 'Enter' && setChosen({ module: module?.id, bo: bo.id, component: c.id })
                        }
                        role="button"
                        tabIndex={0}
                      >
                        <Handle
                          provided={provided}
                          title={`Drag ${c.name} to reorder it, onto another component to nest it, or onto a business object to move it there`}
                        />
                        {/* A sub-component is indented, railed and marked:
                            indentation alone is a guess at this size. */}
                        {depth > 0 && <span className="lib-nest-mark">↳</span>}
                        {/* A component with sub-components folds them away.
                            Clicking it must not also select the row, which is
                            what the row itself does. */}
                        {kids.get(c.id) ? (
                          <button
                            type="button"
                            className="lib-fold"
                            aria-expanded={!isFolded(c.id)}
                            aria-label={`${isFolded(c.id) ? 'Expand' : 'Collapse'} ${c.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleFold(c.id);
                            }}
                          >
                            {isFolded(c.id) ? '›' : '⌄'}
                          </button>
                        ) : (
                          <span className="lib-fold is-empty" aria-hidden="true" />
                        )}
                        <span className="lib-row-name">{c.name}</span>
                        {/* What it is hiding, so a fold is not a disappearance. */}
                        {isFolded(c.id) && <span className="lib-row-count">{kids.get(c.id)}</span>}
                        {snapshot.combineTargetFor ? (
                          <span className="lib-nest-hint">↳ nest inside</span>
                        ) : (
                          <StatePill label={isReady(c) ? 'Ready to use' : 'Template needed'} />
                        )}
                      </div>
                    )}
                  </Draggable>
                ))
            ) : (
              <EmptyNote>Choose a business object.</EmptyNote>
            )}
          </Column>
        </div>
        {/* What a drop will do, said while the row is in the air. The room it
            takes is kept either way, so nothing shifts when a drag starts. */}
        <p className="lib-says field-hint" role="status">
          {dragging === 'module'
            ? 'Drop it higher or lower to reorder the modules. A module sits under nothing, so there is nowhere else for it to go.'
            : dragging === 'bo'
              ? 'Drop it higher or lower to reorder it, or onto a module to move it into that module.'
              : dragging === 'component'
                ? 'Drop it higher or lower to reorder it, onto another component to nest it inside that one, or onto a business object to move it there — its own object takes it back out of its parent.'
                : 'Take a row by its ⠿ handle to reorder it, or drop it onto a row in the list to its left to move it there.'}
        </p>
      </DragDropContext>

      <Detail
        module={module}
        bo={bo}
        component={component}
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
  onChoose,
  onEdit,
  onTemplate,
  onRemove,
}: {
  module: Module | null;
  bo: BusinessObject | null;
  component: Component | null;
  onChoose: (next: { module?: number; bo?: number; component?: number }) => void;
  onEdit: (edit: Edit) => void;
  onTemplate: (component: Component) => void;
  onRemove: (removal: Removal) => void;
}) {
  // The workspaces a component is used in, by name: the count alone says how
  // much is riding on it, not what would have to change.
  const workspaces = useWorkspaces();
  const inWorkspaces = (component && workspaces.data?.filter((w) => w.componentIds.includes(component.id))) || [];

  if (!module) {
    return (
      <div className="lib-detail is-empty">
        <EmptyNote>Choose a module to see what is in it.</EmptyNote>
      </div>
    );
  }

  const trail = [module.name, bo?.name, component?.name].filter(Boolean).join(' › ');
  const title = component?.name ?? bo?.name ?? module.name;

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
              {isReady(component) ? 'Replace template' : 'Upload template'}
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
            <Fact label="Mandatory" value={component.mandatory ? 'Yes' : 'No — optional'} />
            <Fact
              label="Template"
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
            {inWorkspaces.length > 0 && (
              <Fact
                label="Workspaces"
                value={
                  <ul className="lib-workspace-list">
                    {inWorkspaces.map((w) => (
                      <li key={w.id}>
                        {/* A new tab: the library is where someone is
                            working, and opening a workspace should not take
                            it away from them. */}
                        <Link to={`/workspaces/${w.id}`} target="_blank" rel="noreferrer">
                          {w.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                }
              />
            )}
          </section>
          {!isReady(component) && (
            <p className="field-hint">
              A component&apos;s attributes come from its template, so there is nothing for a workspace to load until
              the file is in.
            </p>
          )}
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
