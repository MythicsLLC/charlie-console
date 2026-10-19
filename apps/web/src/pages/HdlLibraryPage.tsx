/* The HDL Library (admin): modules > business objects > components, with
 * drag to reorder (and, for components, to nest). Golden template files
 * arrive with component attributes in Phase 2. */

import { Button, ConfirmModal, cx, EmptyNote, IconButton, Modal, PageHeader, Pill, Switch } from '@charlie/ui';
import { useRef, useState, type DragEvent, type FormEvent } from 'react';

import {
  useCatalog,
  useCatalogChange,
  useUploadTemplate,
  type BusinessObject,
  type Component,
  type Module,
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
          const detail = changed.length ? ` (${changed.join(', ')})` : '';
          return `${component.name}: ${plural(saved.attributeCount, 'attribute')}${detail}.`;
        },
      ).then(onClose),
    );
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Upload .dat template — ${component.name}`}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!file || upload.isPending}>
            {replacing ? 'Replace template' : 'Save template'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        Its attributes become the golden template for <b>{component.name}</b>. A whole business-object file works too.
      </p>
      <div className="excel-strip">
        <span className="excel-icon" aria-hidden="true">
          &#128196;
        </span>
        <div>
          <b>.dat file</b>
          <div className="dim">{file ? <span className="mono">{file.name}</span> : 'No file selected'}</div>
        </div>
        <Button size="sm" className="push-right" onClick={() => picker.current?.click()}>
          Choose file
        </Button>
      </div>
      <input
        ref={picker}
        type="file"
        accept=".dat,text/plain"
        hidden
        aria-label={`Choose a .dat template for ${component.name}`}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
    </Modal>
  );
}

function EntityModal({ edit, onClose }: { edit: Edit; onClose: () => void }) {
  const change = useCatalogChange();
  const run = useRun();
  const current = edit.kind === 'module' ? edit.module : edit.kind === 'bo' ? edit.bo : edit.component;
  const [name, setName] = useState(current?.name ?? '');
  const [mandatory, setMandatory] = useState(edit.kind === 'component' ? (edit.component?.mandatory ?? false) : false);
  const [parentId, setParentId] = useState<number | null>(
    edit.kind === 'component' ? (edit.component?.parentId ?? edit.parentId ?? null) : null,
  );
  const noun = edit.kind === 'module' ? 'module' : edit.kind === 'bo' ? 'business object' : 'component';
  const title = current ? `Edit ${current.name}` : `Add ${noun}`;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const value = name.trim();
    if (!value) return;
    let request: { path: string; method: 'POST' | 'PATCH'; body: unknown };
    if (edit.kind === 'module') {
      request = edit.module
        ? { path: `/api/catalog/modules/${edit.module.id}`, method: 'PATCH', body: { name: value } }
        : { path: '/api/catalog/modules', method: 'POST', body: { name: value } };
    } else if (edit.kind === 'bo') {
      request = edit.bo
        ? { path: `/api/catalog/business-objects/${edit.bo.id}`, method: 'PATCH', body: { name: value } }
        : { path: `/api/catalog/modules/${edit.module.id}/business-objects`, method: 'POST', body: { name: value } };
    } else {
      const body = { name: value, mandatory, parentId };
      request = edit.component
        ? { path: `/api/catalog/components/${edit.component.id}`, method: 'PATCH', body }
        : { path: `/api/catalog/business-objects/${edit.bo.id}/components`, method: 'POST', body };
    }
    quietly(run(() => change.mutateAsync(request), current ? `Saved ${value}` : `Added ${value}`).then(onClose));
  }

  // A component can't nest under itself or anything nested inside it.
  const blocked = new Set<number>();
  if (edit.kind === 'component' && edit.component) {
    const self = edit.component.id;
    blocked.add(self);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of edit.bo.components) {
        if (c.parentId !== null && blocked.has(c.parentId) && !blocked.has(c.id)) {
          blocked.add(c.id);
          grew = true;
        }
      }
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => submit()} disabled={!name.trim() || change.isPending}>
            {current ? 'Save' : `Add ${noun}`}
          </Button>
        </>
      }
    >
      <form onSubmit={submit}>
        <div className="form-field field-gap">
          <label htmlFor="cat_name">{noun.charAt(0).toUpperCase() + noun.slice(1)} name</label>
          <input id="cat_name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        {edit.kind === 'component' && (
          <>
            <div className="form-field field-gap">
              <label htmlFor="cat_parent">Nested under</label>
              <select
                id="cat_parent"
                value={parentId ?? ''}
                onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">None — top-level in this business object</option>
                {edit.bo.components
                  .filter((c) => !blocked.has(c.id))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
              <span className="field-hint">
                A component can nest under another one in the same business object — Work Terms under Work Relationship,
                say.
              </span>
            </div>
            <div className="form-field">
              <label htmlFor="cat_mandatory">Cloud upload</label>
              <div className="switch-row">
                <Switch checked={mandatory} onChange={setMandatory} label="Mandatory" />
                <span>{mandatory ? 'Mandatory' : 'Optional'}</span>
              </div>
              <span className="field-hint">
                {mandatory
                  ? "Counted in its business object's validated indicator in the workspace sidebar. Never blocks cloud upload."
                  : "Not counted in its business object's validated indicator in the workspace sidebar."}
              </span>
            </div>
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------- drag
type DragItem =
  | { kind: 'module'; id: number }
  | { kind: 'bo'; id: number; moduleId: number }
  | { kind: 'component'; id: number; boId: number };

type Zone = 'before' | 'after' | 'nest';

function zoneOf(event: DragEvent<HTMLElement>, allowNest: boolean): Zone {
  const rect = event.currentTarget.getBoundingClientRect();
  const y = event.clientY - rect.top;
  if (allowNest && y > rect.height * 0.25 && y < rect.height * 0.75) return 'nest';
  return y < rect.height / 2 ? 'before' : 'after';
}

/** Move `id` to sit before/after `target` in `ids`. */
function moved(ids: number[], id: number, target: number, zone: 'before' | 'after'): number[] {
  const rest = ids.filter((x) => x !== id);
  const at = rest.indexOf(target) + (zone === 'after' ? 1 : 0);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

// ------------------------------------------------------------------- page
function usage(c: Component): string {
  if (!c.workspaceCount && !c.ruleCount) return '';
  return [c.workspaceCount && plural(c.workspaceCount, 'workspace'), c.ruleCount && plural(c.ruleCount, 'rule')]
    .filter(Boolean)
    .join(' · ');
}

export function HdlLibraryPage() {
  const catalog = useCatalog();
  const change = useCatalogChange();
  const run = useRun();
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<Edit | null>(null);
  const [template, setTemplate] = useState<Component | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const drag = useRef<DragItem | null>(null);
  const [dropMark, setDropMark] = useState<{ key: string; zone: Zone | 'out' } | null>(null);

  if (!catalog.data) return <PageState error={catalog.error} />;
  const modules = catalog.data;
  const needle = filter.trim().toLowerCase();
  const total = modules.reduce((n, m) => n + m.businessObjects.reduce((k, bo) => k + bo.components.length, 0), 0);

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
  };
  const isOpen = (key: string) => !!needle || !collapsed.has(key);
  // Adding a nested component to a folded parent would otherwise hide it.
  const expand = (key: string) =>
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });

  /** Caret for a component that has nested components; a spacer keeps the
   *  names of childless siblings in line with it. */
  function caret(key: string, name: string, kids: number, spacer: boolean) {
    if (!kids) return spacer ? <span className="tree-caret" aria-hidden="true" /> : null;
    const open = isOpen(key);
    return (
      <button
        type="button"
        className="tree-caret tree-caret-btn catalog-caret"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`}
        onClick={() => toggle(key)}
      >
        {open ? '⌄' : '›'}
      </button>
    );
  }

  const send = (path: string, method: 'PUT' | 'PATCH', body: unknown) =>
    quietly(run(() => change.mutateAsync({ path, method, body })));

  // Drop handling: same kind, same parent only; components may also nest.
  function allow(target: DragItem): boolean {
    const item = drag.current;
    if (!item || item.kind !== target.kind || item.id === target.id) return false;
    if (item.kind === 'bo' && target.kind === 'bo') return item.moduleId === target.moduleId;
    if (item.kind === 'component' && target.kind === 'component') return item.boId === target.boId;
    return true;
  }
  const dropProps = (target: DragItem, key: string, siblings: number[], path: string) => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!allow(target)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropMark({ key, zone: zoneOf(e, target.kind === 'component') });
    },
    onDragLeave: () => setDropMark((mark) => (mark?.key === key ? null : mark)),
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      const item = drag.current;
      setDropMark(null);
      if (!item || !allow(target)) return;
      e.preventDefault();
      e.stopPropagation();
      const zone = zoneOf(e, target.kind === 'component');
      if (zone === 'nest') send(`/api/catalog/components/${item.id}`, 'PATCH', { parentId: target.id });
      else send(path, 'PUT', { ids: moved(siblings, item.id, target.id, zone) });
    },
  });
  const markClass = (key: string) =>
    dropMark?.key === key
      ? dropMark.zone === 'nest'
        ? 'drop-nest'
        : dropMark.zone === 'after'
          ? 'drop-after'
          : dropMark.zone === 'out'
            ? 'drop-nest-out'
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

  function templateLine(c: Component) {
    if (!c.template) {
      return (
        <>
          <span className="template-dot" />
          <span className="dim">No template yet</span>
        </>
      );
    }
    return (
      <>
        <span className="template-dot is-set" />
        <span className="dim">
          <span className="mono">{c.template.fileName}</span> · {plural(c.template.attributeCount, 'attribute')} ·{' '}
          {relTime(c.template.uploadedAt)}
        </span>
      </>
    );
  }

  function subRow(bo: BusinessObject, c: Component, depth: number) {
    const kids = bo.components.filter((k) => k.parentId === c.id);
    const key = `c${c.id}`;
    const foldKey = `k${c.id}`;
    const open = isOpen(foldKey);
    const siblings = bo.components.map((x) => x.id);
    return (
      <div
        key={c.id}
        className={cx('catalog-subrow', markClass(key))}
        data-depth={depth}
        {...dropProps(
          { kind: 'component', id: c.id, boId: bo.id },
          key,
          siblings,
          `/api/catalog/business-objects/${bo.id}/components/order`,
        )}
      >
        <div className="catalog-subrow-head">
          {handle({ kind: 'component', id: c.id, boId: bo.id }, 'Drag to reorder or nest')}
          {caret(foldKey, c.name, kids.length, true)}
          <span className="catalog-subrow-name">{c.name}</span>
          {!c.mandatory && <Pill>Optional</Pill>}
          {kids.length > 0 && !open && (
            <span className="catalog-nested-count">{plural(kids.length, 'nested component')}</span>
          )}
          <div className="catalog-subrow-icons">
            <IconButton
              className="icon-btn-sm"
              label={`Edit ${c.name}`}
              onClick={() => setEdit({ kind: 'component', bo, component: c })}
            >
              ✎
            </IconButton>
            <IconButton
              className="icon-btn-sm"
              label={`Delete ${c.name}`}
              onClick={() => setRemoval({ kind: 'component', component: c })}
            >
              ✕
            </IconButton>
          </div>
        </div>
        <div className="catalog-subrow-body">
          <div className="catalog-subrow-meta">{templateLine(c)}</div>
          <div className={cx('catalog-card-usage', !usage(c) && 'dim')}>
            {usage(c) ? `Used in ${usage(c)}` : 'Not used anywhere yet'}
          </div>
          <div className="catalog-subrow-actions">
            <Button size="sm" variant="tint" onClick={() => setTemplate(c)}>
              {c.template ? 'Replace Template File' : '+ Add Template File'}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                expand(foldKey);
                setEdit({ kind: 'component', bo, parentId: c.id });
              }}
            >
              + Add Component
            </Button>
          </div>
        </div>
        {open && kids.map((k) => subRow(bo, k, depth + 1))}
      </div>
    );
  }

  function matches(bo: BusinessObject, module: Module, c: Component): boolean {
    if (!needle) return true;
    const descendants = (id: number): Component[] =>
      bo.components.filter((k) => k.parentId === id).flatMap((k) => [k, ...descendants(k.id)]);
    return [c, ...descendants(c.id)].some((x) => `${x.name} ${bo.name} ${module.name}`.toLowerCase().includes(needle));
  }

  function card(bo: BusinessObject, c: Component) {
    const kids = bo.components.filter((k) => k.parentId === c.id);
    const key = `c${c.id}`;
    const foldKey = `k${c.id}`;
    const open = isOpen(foldKey);
    const siblings = bo.components.map((x) => x.id);
    return (
      <div
        key={c.id}
        className={cx('catalog-card', markClass(key))}
        {...dropProps(
          { kind: 'component', id: c.id, boId: bo.id },
          key,
          siblings,
          `/api/catalog/business-objects/${bo.id}/components/order`,
        )}
      >
        <div className="catalog-card-head">
          <div className="catalog-card-title">
            {handle(
              { kind: 'component', id: c.id, boId: bo.id },
              'Drag to reorder, or onto another component to nest it',
            )}{' '}
            {caret(foldKey, c.name, kids.length, false)} {c.name} {!c.mandatory && <Pill>Optional</Pill>}
            {kids.length > 0 && !open && (
              <span className="catalog-nested-count">{plural(kids.length, 'nested component')}</span>
            )}
          </div>
          <div className="row-actions">
            <IconButton
              className="icon-btn-sm"
              label={`Edit ${c.name}`}
              onClick={() => setEdit({ kind: 'component', bo, component: c })}
            >
              ✎
            </IconButton>
            <IconButton
              className="icon-btn-sm"
              label={`Delete ${c.name}`}
              onClick={() => setRemoval({ kind: 'component', component: c })}
            >
              ✕
            </IconButton>
          </div>
        </div>
        <div className="catalog-card-template">{templateLine(c)}</div>
        <div className={cx('catalog-card-usage', !usage(c) && 'dim')}>
          {usage(c) ? `Used in ${usage(c)}` : 'Not used anywhere yet'}
        </div>
        <div className="catalog-card-foot">
          <Button size="sm" variant="tint" onClick={() => setTemplate(c)}>
            {c.template ? 'Replace Template File' : '+ Add Template File'}
          </Button>
        </div>
        <Button
          size="sm"
          className="catalog-card-subbtn"
          onClick={() => {
            expand(foldKey);
            setEdit({ kind: 'component', bo, parentId: c.id });
          }}
        >
          + Add Component
        </Button>
        {kids.length > 0 && open && <div className="catalog-subtree">{kids.map((k) => subRow(bo, k, 0))}</div>}
      </div>
    );
  }

  function boPanel(module: Module, bo: BusinessObject) {
    const key = `b${bo.id}`;
    const open = isOpen(key);
    const top = bo.components.filter((c) => c.parentId === null && matches(bo, module, c));
    if (needle && !top.length && !bo.name.toLowerCase().includes(needle)) return null;
    const gridKey = `g${bo.id}`;
    return (
      <div key={bo.id} className="panel catalog-bo-panel">
        <div
          className={cx('catalog-module-head', markClass(key))}
          {...dropProps(
            { kind: 'bo', id: bo.id, moduleId: module.id },
            key,
            module.businessObjects.map((b) => b.id),
            `/api/catalog/modules/${module.id}/business-objects/order`,
          )}
        >
          {handle({ kind: 'bo', id: bo.id, moduleId: module.id }, 'Drag to reorder within its module')}
          <button className="catalog-toggle" aria-expanded={open} onClick={() => toggle(key)}>
            <span className="tree-caret">{open ? '⌄' : '›'}</span>
            <span className="catalog-module-title">{bo.name}</span>
            <span className="dim">{plural(bo.components.length, 'component')}</span>
          </button>
          <div className="row-actions">
            <Button size="sm" variant="primary" onClick={() => setEdit({ kind: 'component', bo })}>
              + Add Component
            </Button>
            <IconButton
              className="icon-btn-sm"
              label={`Edit ${bo.name}`}
              onClick={() => setEdit({ kind: 'bo', module, bo })}
            >
              ✎
            </IconButton>
            <IconButton
              className="icon-btn-sm"
              label={`Delete ${bo.name}`}
              onClick={() => setRemoval({ kind: 'bo', bo })}
            >
              ✕
            </IconButton>
          </div>
        </div>
        {open &&
          (top.length ? (
            <div
              className={cx('catalog-grid', markClass(gridKey))}
              onDragOver={(e) => {
                const item = drag.current;
                if (item?.kind !== 'component' || item.boId !== bo.id) return;
                const nested = bo.components.find((c) => c.id === item.id)?.parentId !== null;
                if (!nested) return;
                e.preventDefault();
                setDropMark({ key: gridKey, zone: 'out' });
              }}
              onDrop={(e) => {
                const item = drag.current;
                setDropMark(null);
                if (item?.kind !== 'component' || item.boId !== bo.id) return;
                e.preventDefault();
                // Dropped on the grid's background: back to top level.
                send(`/api/catalog/components/${item.id}`, 'PATCH', { parentId: null });
              }}
            >
              {top.map((c) => card(bo, c))}
            </div>
          ) : (
            <EmptyNote>No components yet.</EmptyNote>
          ))}
      </div>
    );
  }

  function moduleSection(module: Module) {
    const key = `m${module.id}`;
    const open = isOpen(key);
    const panels = module.businessObjects.map((bo) => boPanel(module, bo)).filter(Boolean);
    if (needle && !panels.length && !module.name.toLowerCase().includes(needle)) return null;
    return (
      <div key={module.id} className="panel catalog-module-section">
        <div
          className={cx('catalog-module-section-head', markClass(key))}
          {...dropProps(
            { kind: 'module', id: module.id },
            key,
            modules.map((m) => m.id),
            '/api/catalog/modules/order',
          )}
        >
          {handle({ kind: 'module', id: module.id }, 'Drag to reorder')}
          <button className="catalog-module-toggle" aria-expanded={open} onClick={() => toggle(key)}>
            <span className="tree-caret">{open ? '⌄' : '›'}</span>
            <span className="catalog-module-section-title">{module.name}</span>
            <span className="dim">{plural(module.businessObjects.length, 'business object')}</span>
          </button>
          <div className="row-actions">
            <Button size="sm" variant="primary" onClick={() => setEdit({ kind: 'bo', module })}>
              + Add BO
            </Button>
            <IconButton
              className="icon-btn-sm"
              label={`Edit ${module.name}`}
              onClick={() => setEdit({ kind: 'module', module })}
            >
              ✎
            </IconButton>
            <IconButton
              className="icon-btn-sm"
              label={`Delete ${module.name}`}
              onClick={() => setRemoval({ kind: 'module', module })}
            >
              ✕
            </IconButton>
          </div>
        </div>
        {open && (
          <div className="catalog-module-section-body">
            {module.businessObjects.length ? panels : <EmptyNote>No business objects yet.</EmptyNote>}
          </div>
        )}
      </div>
    );
  }

  const removalPath =
    removal?.kind === 'module'
      ? `/api/catalog/modules/${removal.module.id}`
      : removal?.kind === 'bo'
        ? `/api/catalog/business-objects/${removal.bo.id}`
        : removal
          ? `/api/catalog/components/${removal.component.id}`
          : '';
  const removalName =
    removal?.kind === 'module'
      ? removal.module.name
      : removal?.kind === 'bo'
        ? removal.bo.name
        : removal?.component.name;

  return (
    <div className="page">
      <PageHeader
        title="HDL Library"
        intro="Modules, business objects and components, with their golden templates."
        actions={
          <Button variant="primary" onClick={() => setEdit({ kind: 'module' })}>
            + Add module
          </Button>
        }
      />
      {modules.length > 0 && (
        <div className="cloud-toolbar">
          <input
            aria-label="Filter the library"
            placeholder="Filter by component, business object, module…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span className="count">{plural(total, 'component')}</span>
        </div>
      )}
      {modules.length ? (
        modules.map(moduleSection)
      ) : (
        <EmptyNote>The library is empty. Add a module to get started.</EmptyNote>
      )}

      {edit && <EntityModal edit={edit} onClose={() => setEdit(null)} />}
      {template && <TemplateModal component={template} onClose={() => setTemplate(null)} />}
      {removal && (
        <ConfirmModal
          open
          onOpenChange={(open) => !open && setRemoval(null)}
          title={`Delete ${removalName}`}
          confirmLabel="Delete"
          danger
          onConfirm={() =>
            run(() => change.mutateAsync({ path: removalPath, method: 'DELETE' }), `Deleted ${removalName}`)
          }
        >
          Delete <b>{removalName}</b> from the HDL Library? Anything still using it has to go first.
        </ConfirmModal>
      )}
    </div>
  );
}
