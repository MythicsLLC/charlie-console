/* The HDL Library (admin): the Oracle HCM catalog as one tree, and whatever
 * is chosen explained beside it.
 *
 * It was three narrow columns - modules, then that module's business objects,
 * then that object's components - which meant the shape of the catalog was
 * never on the screen at once. Worse, the one place the shape actually
 * matters was the cramped third column: a component can nest inside another
 * (Oracle's Work Relationship holds Work Terms, which hold an Assignment),
 * and that hierarchy was an indent in a list that had no room for one.
 *
 * So the catalog is a tree. A module holds business objects, a business
 * object holds components, and a component holds its sub-components, however
 * deep they go - each one a row, indented behind a rail, and foldable. That
 * is what the catalog is, so that is what it looks like.
 *
 * A component is ready to use once its template is uploaded: the template is
 * where its attributes come from, so until there is one there is nothing for
 * a workspace to load. Every row carries how many of the components beneath
 * it are ready, so an unfinished corner of the catalog is visible from the
 * top without opening anything.
 *
 * Attributes themselves are not shown here. They belong to the template that
 * carries them, and a workspace is where anyone looks at them. Nor are rules:
 * they are written and read in the Rule Library, and this page is the
 * structures they are written against.
 *
 * Rearranging used to be drag and drop: a tiny handle to find, and a drop
 * that meant "reorder" between two rows and "nest inside" on top of one.
 * Which of the two you were about to get was a guess until you let go. It is
 * now four labelled buttons on the chosen row - Move up, Move down, Nest
 * under the row above, Move out - and a box to move something to another
 * parent. The same four moves, said out loud, reachable from the keyboard,
 * and each one telling you what it will do before you do it.
 */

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

  const under = edit.kind === 'component' && !existing && edit.parentId != null;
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
        {under && (
          <p className="pick-intro">
            A sub-component: it will sit inside its parent in the tree, the way Oracle nests Work Terms inside a Work
            Relationship.
          </p>
        )}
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

// -------------------------------------------------------------- the catalog
/** A component is ready once its template is in: the template is where its
 *  attributes come from, so without one there is nothing to load - and no
 *  workspace will take it, which is the same predicate (`api/core`). */
const isReady = hasTemplate;

type Kind = 'module' | 'bo' | 'component';

/** One row of the tree, and everything the row and the panel beside it need
 *  to say about that row without looking it up again. */
interface Node {
  key: string;
  kind: Kind;
  id: number;
  name: string;
  /** 0 for a module, 1 for a business object, 2+ for a component and each
   *  level of sub-component under it. */
  depth: number;
  parent: string | null;
  module: Module;
  bo: BusinessObject | null;
  component: Component | null;
  /** Rows directly inside this one, which is what the fold control is for. */
  kids: number;
  /** Components at or beneath this row, and how many of them are ready. A
   *  module says it at a glance, so an unfinished corner of the catalog
   *  shows from the top without anything being opened. */
  total: number;
  ready: number;
}

const key = (kind: Kind, id: number): string => `${kind}:${id}`;

/** The whole catalog as rows, parents before what is inside them. */
function build(modules: Module[]): Node[] {
  const out: Node[] = [];
  const kidsOf = (bo: BusinessObject, parentId: number | null): Component[] =>
    bo.components.filter((c) => c.parentId === parentId);

  const walk = (module: Module, bo: BusinessObject, parentId: number | null, parentKey: string, depth: number) => {
    for (const c of kidsOf(bo, parentId)) {
      const mine = key('component', c.id);
      out.push({
        key: mine,
        kind: 'component',
        id: c.id,
        name: c.name,
        depth,
        parent: parentKey,
        module,
        bo,
        component: c,
        kids: kidsOf(bo, c.id).length,
        total: 1,
        ready: isReady(c) ? 1 : 0,
      });
      walk(module, bo, c.id, mine, depth + 1);
    }
  };

  for (const m of modules) {
    const all = m.businessObjects.flatMap((b) => b.components);
    const mk = key('module', m.id);
    out.push({
      key: mk,
      kind: 'module',
      id: m.id,
      name: m.name,
      depth: 0,
      parent: null,
      module: m,
      bo: null,
      component: null,
      kids: m.businessObjects.length,
      total: all.length,
      ready: all.filter(isReady).length,
    });
    for (const b of m.businessObjects) {
      const bk = key('bo', b.id);
      out.push({
        key: bk,
        kind: 'bo',
        id: b.id,
        name: b.name,
        depth: 1,
        parent: mk,
        module: m,
        bo: b,
        component: null,
        kids: b.components.filter((c) => c.parentId === null).length,
        total: b.components.length,
        ready: b.components.filter(isReady).length,
      });
      walk(m, b, null, bk, 2);
    }
  }
  return out;
}

const hit = (name: string, needle: string): boolean => name.toLowerCase().includes(needle);

function usage(c: Component): string {
  return [c.workspaceCount && plural(c.workspaceCount, 'workspace'), c.ruleCount && plural(c.ruleCount, 'rule')]
    .filter(Boolean)
    .join(' · ');
}

/** What a row is, in a word, for the chip that precedes its name. One
 *  letter would fit; the word is what stops a tree of three kinds of thing
 *  reading as one kind at three indents. */
const NOUN: Record<Kind, string> = { module: 'Module', bo: 'Object', component: 'Component' };

// ----------------------------------------------------------------- the tree
function TreeRow({
  node,
  active,
  folded,
  onPick,
  onFold,
  onAdd,
}: {
  node: Node;
  active: boolean;
  folded: boolean;
  onPick: () => void;
  onFold: () => void;
  onAdd: () => void;
}) {
  const ready = node.kind === 'component' ? isReady(node.component as Component) : node.ready === node.total;
  return (
    <div
      className={cx('lib-node', `is-${node.kind}`, active && 'active')}
      style={{ paddingLeft: `${8 + node.depth * 18}px` }}
      data-depth={node.depth}
      role="treeitem"
      aria-selected={active}
      aria-level={node.depth + 1}
      aria-expanded={node.kids ? !folded : undefined}
      tabIndex={0}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick();
        }
        // The arrows an outline is expected to answer to.
        if (e.key === 'ArrowRight' && node.kids && folded) onFold();
        if (e.key === 'ArrowLeft' && node.kids && !folded) onFold();
      }}
    >
      {/* Opens and closes what is inside. The empty one is a spacer, so the
          names stay in a line whether or not a row has anything in it. */}
      {node.kids ? (
        <button
          type="button"
          className="lib-twist"
          aria-label={`${folded ? 'Expand' : 'Collapse'} ${node.name}`}
          aria-expanded={!folded}
          onClick={(e) => {
            e.stopPropagation();
            onFold();
          }}
        >
          {folded ? '▸' : '▾'}
        </button>
      ) : (
        <span className="lib-twist is-empty" aria-hidden="true" />
      )}

      <span className={cx('lib-kind', `is-${node.kind}`)}>{NOUN[node.kind]}</span>
      <span className="lib-node-name">{node.name}</span>

      {/* What is inside, and how much of it is usable. A component says its
          own attribute count, because that is what its template gave it. */}
      {node.kind === 'component' ? (
        <span className="lib-node-meta">
          {node.component?.attributeCount ? plural(node.component.attributeCount, 'attribute') : 'no attributes yet'}
        </span>
      ) : (
        <span className="lib-node-meta">{node.total ? `${node.ready}/${node.total} ready` : 'nothing in it yet'}</span>
      )}

      <span
        className={cx('lib-dot', ready ? 'is-ok' : 'is-wait')}
        title={
          node.kind === 'component'
            ? ready
              ? 'Ready to use'
              : 'Template needed'
            : `${node.ready} of ${node.total} components ready`
        }
        aria-hidden="true"
      />

      {/* Adding where the thing will live, rather than at the top of a list
          whose end you then have to find. */}
      {node.kind !== 'component' || node.bo ? (
        <IconButton
          className="icon-btn-sm lib-node-add"
          label={
            node.kind === 'module'
              ? `New business object in ${node.name}`
              : node.kind === 'bo'
                ? `New component in ${node.name}`
                : `New sub-component inside ${node.name}`
          }
          onClick={(e) => {
            e.stopPropagation();
            onAdd();
          }}
        >
          +
        </IconButton>
      ) : null}
    </div>
  );
}

/** What is inside the chosen row, as a tree of its own: the business objects
 *  of a module, the components of a business object, the sub-components of a
 *  component. The page's own tree says where the thing sits; this says what
 *  it contains, which is the question the panel is answering. */
function Inside({
  nodes,
  root,
  label,
  under,
  onPick,
  onAdd,
}: {
  nodes: Node[];
  root: Node;
  label: string;
  under: string;
  onPick: (key: string) => void;
  onAdd: () => void;
}) {
  // Everything beneath this row, at the depth it sits at relative to it.
  const inside: Node[] = [];
  const keep = new Set([root.key]);
  for (const n of nodes) {
    if (n.parent && keep.has(n.parent)) {
      keep.add(n.key);
      inside.push(n);
    }
  }

  return (
    <section aria-label={`${label} of ${under}`}>
      <h3 className="lib-sub">
        {label} <Tag>{inside.length}</Tag>
      </h3>
      {inside.length ? (
        <div className="lib-inside">
          {inside.map((n) => (
            <button
              type="button"
              key={n.key}
              className="lib-inside-row"
              style={{ paddingLeft: `${10 + (n.depth - root.depth - 1) * 18}px` }}
              onClick={() => onPick(n.key)}
            >
              {n.depth > root.depth + 1 && <span className="lib-inside-mark">↳</span>}
              <span className="lib-inside-name">{n.name}</span>
              <span className="lib-inside-meta">
                {n.kind === 'component'
                  ? isReady(n.component as Component)
                    ? plural(n.component?.attributeCount ?? 0, 'attribute')
                    : 'Template needed'
                  : `${n.ready}/${n.total} ready`}
              </span>
              <span
                className={cx(
                  'lib-dot',
                  (n.kind === 'component' ? isReady(n.component as Component) : n.ready === n.total)
                    ? 'is-ok'
                    : 'is-wait',
                )}
                aria-hidden="true"
              />
            </button>
          ))}
        </div>
      ) : (
        <EmptyNote action={<Button onClick={onAdd}>+ Add</Button>}>Nothing inside it yet.</EmptyNote>
      )}
    </section>
  );
}

export function HdlLibraryPage() {
  const catalog = useCatalog();
  const change = useCatalogChange();
  const run = useRun();
  const [picked, setPicked] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<Edit | null>(null);
  const [template, setTemplate] = useState<Component | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);

  if (!catalog.data) return <PageState error={catalog.error} />;
  const modules = catalog.data;
  const nodes = build(modules);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  // The chosen row, against the catalog as it now stands: something deleted
  // under us simply is not chosen any more.
  const node = (picked && byKey.get(picked)) || null;

  const needle = find.trim().toLowerCase();
  // Searching ignores folds and keeps the ancestors of a match, so a
  // sub-component four levels down can still be reached by its name.
  const matched = new Set<string>();
  if (needle) {
    for (const n of nodes) {
      if (!hit(n.name, needle)) continue;
      matched.add(n.key);
      for (let p = n.parent; p; p = byKey.get(p)?.parent ?? null) matched.add(p);
    }
  }
  const hidden = new Set<string>();
  for (const n of nodes) {
    if (n.parent && (hidden.has(n.parent) || folded.has(n.parent))) hidden.add(n.key);
  }
  const shown = needle ? nodes.filter((n) => matched.has(n.key)) : nodes.filter((n) => !hidden.has(n.key));

  const total = nodes.filter((n) => n.kind === 'component').length;
  const ready = nodes.filter((n) => n.kind === 'component' && isReady(n.component as Component)).length;

  const toggle = (k: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  const collapseAll = () => setFolded(new Set(nodes.filter((n) => n.kids).map((n) => n.key)));

  const send = (path: string, method: 'PUT' | 'PATCH', body: unknown, said?: string) =>
    quietly(run(() => change.mutateAsync({ path, method, body }), said));

  return (
    <div className="page">
      <PageHeader
        title="HDL Library"
        intro={
          <>
            The Oracle HCM structures every workspace loads: modules, their business objects, and the components — and
            sub-components — under them. A component is ready to use once its template is in.{' '}
            <b>
              {ready} of {total}
            </b>{' '}
            ready.
          </>
        }
      />

      <div className="lib">
        <section className="lib-tree" aria-label="The HDL catalog">
          <header className="lib-tree-head">
            <label className="visually-hidden" htmlFor="lib_find">
              Search the catalog
            </label>
            <input
              id="lib_find"
              className="lib-search"
              type="search"
              value={find}
              placeholder="Search modules, objects, components…"
              onChange={(e) => setFind(e.target.value)}
            />
            <Button size="sm" onClick={() => (folded.size ? setFolded(new Set()) : collapseAll())}>
              {folded.size ? 'Expand all' : 'Collapse all'}
            </Button>
            <IconButton className="icon-btn-sm" label="New module" onClick={() => setEdit({ kind: 'module' })}>
              +
            </IconButton>
          </header>

          <div className="lib-nodes" role="tree" aria-label="Modules, business objects and components">
            {shown.map((n) => (
              <TreeRow
                key={n.key}
                node={n}
                active={n.key === picked}
                folded={!needle && folded.has(n.key)}
                onPick={() => setPicked(n.key)}
                onFold={() => toggle(n.key)}
                onAdd={() => {
                  if (n.kind === 'module') setEdit({ kind: 'bo', module: n.module });
                  else if (n.kind === 'bo' && n.bo) setEdit({ kind: 'component', bo: n.bo });
                  else if (n.bo) setEdit({ kind: 'component', bo: n.bo, parentId: n.id });
                }}
              />
            ))}
            {!shown.length && (
              <EmptyNote>{needle ? `Nothing in the catalog matches “${find.trim()}”.` : 'No modules yet.'}</EmptyNote>
            )}
          </div>
          {needle && (
            <span className="lib-filtered">
              Showing matches and what they sit inside — clear the search to see the whole catalog.
            </span>
          )}
        </section>

        <Detail
          node={node}
          nodes={nodes}
          modules={modules}
          onPick={setPicked}
          onEdit={setEdit}
          onTemplate={setTemplate}
          onRemove={setRemoval}
          onMove={send}
          onUnfold={(k) =>
            setFolded((prev) => {
              if (!prev.has(k)) return prev;
              const next = new Set(prev);
              next.delete(k);
              return next;
            })
          }
        />
      </div>

      {edit && <EditModal edit={edit} onClose={() => setEdit(null)} />}
      {template && <TemplateModal component={template} onClose={() => setTemplate(null)} />}
      {removal && <RemoveModal removal={removal} onClose={() => setRemoval(null)} />}
    </div>
  );
}

// ------------------------------------------------------------ what it holds
/** Each parent's children in the order the catalog gives them, so a move can
 *  be made among siblings and the whole object handed back in tree order -
 *  which is what the reorder route takes (every component once). */
function groupsOf(bo: BusinessObject): Map<number | null, number[]> {
  const groups = new Map<number | null, number[]>();
  for (const c of bo.components) groups.set(c.parentId, [...(groups.get(c.parentId) ?? []), c.id]);
  return groups;
}

function flatten(groups: Map<number | null, number[]>, parent: number | null = null): number[] {
  return (groups.get(parent) ?? []).flatMap((id) => [id, ...flatten(groups, id)]);
}

type Send = (path: string, method: 'PUT' | 'PATCH', body: unknown, said?: string) => void;

function Detail({
  node,
  nodes,
  modules,
  onPick,
  onEdit,
  onTemplate,
  onRemove,
  onMove,
  onUnfold,
}: {
  node: Node | null;
  nodes: Node[];
  modules: Module[];
  onPick: (key: string) => void;
  onEdit: (edit: Edit) => void;
  onTemplate: (component: Component) => void;
  onRemove: (removal: Removal) => void;
  onMove: Send;
  onUnfold: (key: string) => void;
}) {
  // The workspaces a component is used in, by name: the count alone says how
  // much is riding on it, not what would have to change.
  const workspaces = useWorkspaces();
  const component = node?.component ?? null;
  const inWorkspaces = (component && workspaces.data?.filter((w) => w.componentIds.includes(component.id))) || [];

  if (!node) {
    return (
      <section className="lib-detail is-empty" aria-label="Details">
        <EmptyNote>Choose anything in the catalog to see what it is and what is inside it.</EmptyNote>
      </section>
    );
  }

  const { module, bo } = node;
  const trail = [module.name, node.kind !== 'module' ? bo?.name : null, component?.name].filter(Boolean).join(' › ');
  const ready = component ? isReady(component) : node.ready === node.total;

  return (
    <section className="lib-detail" aria-label="Details">
      <header className="lib-detail-head">
        <div>
          <div className="lib-detail-trail">{trail}</div>
          <h2>
            {node.name}
            {component ? (
              <>
                <StatePill label={ready ? 'Ready to use' : 'Template needed'} />
                {!component.mandatory && <Pill>Optional</Pill>}
              </>
            ) : (
              <Pill>{NOUN[node.kind]}</Pill>
            )}
          </h2>
        </div>
        <div className="row-actions">
          {component && (
            <Button variant={ready ? 'default' : 'primary'} onClick={() => onTemplate(component)}>
              {ready ? 'Replace template' : 'Upload template'}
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
            Rename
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

      <div className="lib-detail-body">
        {component && (
          <section className="lib-facts" aria-label={`${component.name} details`}>
            <Fact
              label="Sits inside"
              value={node.parent ? (nodes.find((n) => n.key === node.parent)?.name ?? '—') : (bo?.name ?? '—')}
            />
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
        )}

        {component && !ready && (
          <p className="field-hint">
            A component&apos;s attributes come from its template, so there is nothing for a workspace to load until one
            is uploaded.
          </p>
        )}

        <Inside
          nodes={nodes}
          root={node}
          label={node.kind === 'module' ? 'Business objects' : node.kind === 'bo' ? 'Components' : 'Sub-components'}
          under={node.name}
          onPick={onPick}
          onAdd={() => {
            if (node.kind === 'module') onEdit({ kind: 'bo', module });
            else if (node.kind === 'bo' && bo) onEdit({ kind: 'component', bo });
            else if (bo) onEdit({ kind: 'component', bo, parentId: node.id });
          }}
        />

        <Position node={node} nodes={nodes} modules={modules} onMove={onMove} onUnfold={onUnfold} />
      </div>
    </section>
  );
}

/** Where this row sits, and the four moves that change it.
 *
 *  Every one says what it will do to this row by name - "Nest under Work
 *  Relationship", not an indent arrow - and is disabled, with the reason on
 *  it, when there is nowhere for it to go. That is the whole reason this
 *  replaced dragging: a drag could not tell you any of it until you let go.
 */
function Position({
  node,
  nodes,
  modules,
  onMove,
  onUnfold,
}: {
  node: Node;
  nodes: Node[];
  modules: Module[];
  onMove: Send;
  onUnfold: (key: string) => void;
}) {
  const { module, bo, component } = node;

  // The row's own siblings, in the order the catalog gives them.
  const siblings: number[] =
    node.kind === 'module'
      ? modules.map((m) => m.id)
      : node.kind === 'bo'
        ? module.businessObjects.map((b) => b.id)
        : (bo?.components.filter((c) => c.parentId === (component?.parentId ?? null)).map((c) => c.id) ?? []);
  const at = siblings.indexOf(node.id);
  const nameOf = (id: number, kind: Kind) => nodes.find((n) => n.kind === kind && n.id === id)?.name ?? 'it';

  /** Swap this row with the sibling `step` away, and send the whole list. */
  function shuffle(step: -1 | 1) {
    const next = [...siblings];
    const other = next[at + step];
    const mine = next[at];
    if (other === undefined || mine === undefined) return;
    next[at] = other;
    next[at + step] = mine;
    if (node.kind === 'module') onMove('/api/catalog/modules/order', 'PUT', { ids: next });
    else if (node.kind === 'bo')
      onMove(`/api/catalog/modules/${module.id}/business-objects/order`, 'PUT', { ids: next });
    else if (bo) {
      // The route takes every component of the object exactly once, and reads
      // each one's place from where it sits among its own siblings - so the
      // reordered group goes back into the tree before it is sent.
      const groups = groupsOf(bo);
      groups.set(component?.parentId ?? null, next);
      onMove(`/api/catalog/business-objects/${bo.id}/components/order`, 'PUT', { ids: flatten(groups) });
    }
  }

  const above = at > 0 ? siblings[at - 1] : undefined;
  const parent = component?.parentId ?? null;
  const grandparent = parent === null ? null : (bo?.components.find((c) => c.id === parent)?.parentId ?? null);

  return (
    <section aria-label={`Where ${node.name} sits`}>
      <h3 className="lib-sub">Position</h3>
      <p className="field-hint">
        {node.kind === 'module'
          ? 'Modules are shown in this order everywhere in the console.'
          : node.kind === 'bo'
            ? `Inside ${module.name}, in this order.`
            : parent === null
              ? `At the top level of ${bo?.name}, in this order.`
              : `Inside ${nameOf(parent, 'component')}, in this order.`}{' '}
        {at >= 0 && `${at + 1} of ${siblings.length}.`}
      </p>
      <div className="lib-moves">
        <Button
          size="sm"
          blockedReason={at <= 0 ? `${node.name} is already first` : undefined}
          onClick={() => shuffle(-1)}
        >
          ↑ Move up
        </Button>
        <Button
          size="sm"
          blockedReason={at < 0 || at >= siblings.length - 1 ? `${node.name} is already last` : undefined}
          onClick={() => shuffle(1)}
        >
          ↓ Move down
        </Button>
        {node.kind === 'component' && (
          <>
            <Button
              size="sm"
              blockedReason={above === undefined ? `Nothing above ${node.name} for it to go inside` : undefined}
              onClick={() => {
                if (above === undefined) return;
                // Its new parent opens, so the row does not vanish into a fold.
                onUnfold(key('component', above));
                onMove(
                  `/api/catalog/components/${node.id}`,
                  'PATCH',
                  { parentId: above },
                  `${node.name} is now inside ${nameOf(above, 'component')}`,
                );
              }}
            >
              → Nest inside {above === undefined ? 'the row above' : nameOf(above, 'component')}
            </Button>
            <Button
              size="sm"
              blockedReason={parent === null ? `${node.name} is not inside anything` : undefined}
              onClick={() =>
                onMove(
                  `/api/catalog/components/${node.id}`,
                  'PATCH',
                  { parentId: grandparent },
                  grandparent === null
                    ? `${node.name} is no longer a sub-component`
                    : `${node.name} moved into ${nameOf(grandparent, 'component')}`,
                )
              }
            >
              ← Move out{parent === null ? '' : ` of ${nameOf(parent, 'component')}`}
            </Button>
          </>
        )}
      </div>

      {/* Moving to another parent altogether: a list, because the thing you
          are moving to is often not on the screen. */}
      {node.kind === 'bo' && (
        <Choose
          label="Move to another module"
          value={module.id}
          options={modules.map((m) => ({ id: m.id, name: m.name }))}
          onChoose={(id) =>
            onMove(
              `/api/catalog/business-objects/${node.id}`,
              'PATCH',
              { moduleId: id },
              `Moved ${node.name} into ${nameOf(id, 'module')}`,
            )
          }
        />
      )}
      {node.kind === 'component' && bo && (
        <Choose
          label="Move to another business object"
          value={bo.id}
          options={modules.flatMap((m) => m.businessObjects.map((b) => ({ id: b.id, name: `${m.name} › ${b.name}` })))}
          onChoose={(id) =>
            onMove(
              `/api/catalog/components/${node.id}`,
              'PATCH',
              { businessObjectId: id },
              `Moved ${node.name} into ${nameOf(id, 'bo')} — at its top level`,
            )
          }
        />
      )}
    </section>
  );
}

function Choose({
  label,
  value,
  options,
  onChoose,
}: {
  label: string;
  value: number;
  options: { id: number; name: string }[];
  onChoose: (id: number) => void;
}) {
  const id = `lib_move_${label.replace(/\W+/g, '_')}`;
  return (
    <div className="form-field lib-move-to">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (next !== value) onChoose(next);
        }}
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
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
        quietly(run(() => change.mutateAsync({ path, method: 'DELETE' }), `Deleted ${thing.name}`).then(onClose))
      }
    >
      <p>
        {removal.kind === 'component'
          ? `${thing.name} goes out of the catalog, with its template and attributes. A component that has sub-components, or that a workspace or a rule uses, is refused.`
          : `${thing.name} goes out of the catalog. It is refused while anything is still inside it.`}
      </p>
    </ConfirmModal>
  );
}
