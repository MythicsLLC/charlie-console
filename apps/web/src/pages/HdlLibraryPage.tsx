/* The HDL Library (admin): pick a module and a business object on the left,
 * and the object's components are drawn as a map in the middle.
 *
 * The catalog's one hard fact is that a component can sit inside another -
 * Oracle's Work Relationship holds Work Terms, which hold an Assignment - and
 * every list-shaped version of this page had to fake that with an indent. A
 * map does not have to. The object is the root, a sub-component sits to the
 * right of the one it belongs to, and the chain reads along a line.
 *
 * Three panes, each with one job. The sidebar chooses what is drawn and never
 * lists components, so the canvas is the thing you read rather than a second
 * copy of it. The map shows the shape, and is where you drag a component into
 * another one. The inspector says what the chosen thing is and carries every
 * move as a named button, because a drag is not reachable from a keyboard and
 * a drop target cannot tell you what it will do until you let go.
 *
 * What is chosen lives in the URL (?module=&bo=&node=), so a view of one
 * business object can be sent to somebody and survives a reload.
 *
 * Attributes are not shown here. They belong to the template that carries
 * them, and a workspace is where anyone looks at them. Nor are rules: they
 * are written and read in the Rule Library, and this page is the structures
 * they are written against.
 */

import { Button, ConfirmModal, cx, EmptyNote, Modal, PageHeader, Switch, useToast } from '@charlie/ui';
import { lazy, Suspense, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';

import { useMe } from '../api/auth';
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
import { effectiveTheme, useSystemDark } from '../app/theme';
import { CatalogSidebar, type Found } from '../features/catalog/CatalogSidebar';
import { Inspector } from '../features/catalog/Inspector';
import { nodeId } from '../features/catalog/layout';
import { plural } from '../lib/format';
import { PageState } from '../lib/Loading';
import { PageKeys } from '../lib/ShortcutsProvider';
import type { Shortcut } from '../lib/shortcuts';
import { SaveLine } from '../lib/SaveLine';
import { useAutosave } from '../lib/useAutosave';
import { quietly, useRun } from '../lib/useRun';

/* React Flow is the heaviest thing in the console and only administrators, on
   this one page, ever need it - so it arrives when the page does. */
const CatalogMap = lazy(() => import('../features/catalog/CatalogMap').then((m) => ({ default: m.CatalogMap })));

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
        // A template is read, diffed against what the component already had
        // and written in one request.
        { key: `template:${component.id}`, title: `Reading the template for ${component.name}`, detail: file.name },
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

  const nesting = edit.kind === 'component' && !existing && edit.parentId != null;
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
        {nesting && (
          <p className="pick-intro">
            A sub-component: it is drawn inside its parent on the map, the way Oracle nests Work Terms inside a Work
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

const SIDE_KEY = 'charlie-catalog-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDE_KEY) === '1';
  } catch {
    return false; // storage unavailable: the sidebar is open for this page
  }
}

// ----------------------------------------------------------------- the page
export function HdlLibraryPage() {
  const catalog = useCatalog();
  const workspaces = useWorkspaces();
  const change = useCatalogChange();
  const me = useMe();
  const systemDark = useSystemDark();
  const run = useRun();
  const [params, setParams] = useSearchParams();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [template, setTemplate] = useState<Component | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toast = useToast();

  if (!catalog.data) return <PageState error={catalog.error} />;
  const modules = catalog.data;

  /* What is being looked at, read from the URL and resolved against the
     catalog as it now stands - so a module deleted under us falls back to the
     first one rather than leaving the page blank. */
  const module = modules.find((m) => m.id === Number(params.get('module'))) ?? modules[0] ?? null;
  const bo = module?.businessObjects.find((b) => b.id === Number(params.get('bo'))) ?? null;
  const picked = params.get('node');
  const component =
    (picked?.startsWith('component:') &&
      bo?.components.find((c) => c.id === Number(picked.slice('component:'.length)))) ||
    null;

  const dark = effectiveTheme(me.data?.theme ?? null, systemDark) === 'dark';
  const components = modules.flatMap((m) => m.businessObjects.flatMap((b) => b.components));
  const ready = components.filter(hasTemplate).length;

  function pick(moduleId: number, boId: number | null) {
    const next = new URLSearchParams(params);
    next.set('module', String(moduleId));
    if (boId === null) next.delete('bo');
    else next.set('bo', String(boId));
    next.delete('node');
    setParams(next, { replace: true });
  }

  function toggleSide() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(SIDE_KEY, next ? '1' : '0');
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  }

  /** Straight to a component a search turned up: its object is opened and the
   *  component is the chosen node, so the map arrives with it already lit. */
  function goTo(found: Found) {
    const next = new URLSearchParams(params);
    next.set('module', String(found.module.id));
    next.set('bo', String(found.bo.id));
    next.set('node', nodeId('component', found.component.id));
    setParams(next, { replace: true });
  }

  function choose(id: string | null) {
    const next = new URLSearchParams(params);
    if (id) next.set('node', id);
    else next.delete('node');
    setParams(next, { replace: true });
  }

  const send = (path: string, method: 'PUT' | 'PATCH', body: unknown, said?: string) =>
    quietly(run(() => change.mutateAsync({ path, method, body }), said));

  /** Move a component inside another, or out to the top level. The drag on
   *  the map and the buttons in the inspector both end up here; only the
   *  sentence they report differs. */
  function reparent(moving: Component, parentId: number | null, into: string) {
    send(
      `/api/catalog/components/${moving.id}`,
      'PATCH',
      { parentId },
      parentId === null ? `${moving.name} is no longer a sub-component` : `${moving.name} is now inside ${into}`,
    );
    // Follow it, so what just moved is what the inspector is describing.
    choose(nodeId('component', moving.id));
  }

  /* The page's keys. Everything here is about whatever is open on the left,
   * so each one says what it would act on: `b` adds an object to the module
   * in front of you, `n` a component to the object. What the catalog cannot
   * act on yet is offered and greyed rather than quietly doing nothing.
   *
   * `/` reaches the search box behind the rail when the rail is folded, so
   * it unfolds it first and then puts the caret in - by the id the label
   * already points at, rather than threading a ref through the sidebar. */
  const keys: Shortcut[] = [
    {
      key: '/',
      label: 'Search the catalog',
      run: () => {
        setCollapsed(false);
        requestAnimationFrame(() => document.getElementById('cat_find')?.focus());
      },
    },
    { key: 'm', label: 'New module', run: () => setEdit({ kind: 'module' }) },
    {
      key: 'b',
      label: module ? `New business object in ${module.name}` : 'New business object — no module yet',
      disabled: !module,
      run: () => module && setEdit({ kind: 'bo', module }),
    },
    {
      key: 'n',
      label: bo ? `New component in ${bo.name}` : 'New component — open a business object first',
      disabled: !bo,
      run: () => bo && setEdit({ kind: 'component', bo, parentId: component?.id ?? null }),
    },
    {
      key: 'e',
      label: component ? `Rename ${component.name}` : bo ? `Rename ${bo.name}` : 'Rename — nothing is open',
      disabled: !bo,
      run: () =>
        bo &&
        (component ? setEdit({ kind: 'component', bo, component }) : module && setEdit({ kind: 'bo', module, bo })),
    },
    {
      key: 't',
      label: component ? `Golden template for ${component.name}` : 'Golden template — select a component first',
      disabled: !component,
      run: () => component && setTemplate(component),
    },
    { key: 's', label: collapsed ? 'Show the catalog' : 'Hide the catalog', run: toggleSide },
  ];

  return (
    <div className="page cat-page">
      <PageKeys shortcuts={keys} />
      <PageHeader
        title="HDL Library"
        intro={
          <>
            The Oracle HCM structures every workspace loads. Choose a business object on the left and its components are
            drawn as they nest.{' '}
            <b>
              {ready} of {components.length}
            </b>{' '}
            ready.
          </>
        }
      />

      <div className={cx('cat', collapsed && 'is-rail')}>
        <CatalogSidebar
          modules={modules}
          moduleId={module?.id ?? null}
          boId={bo?.id ?? null}
          collapsed={collapsed}
          onToggle={toggleSide}
          onPick={pick}
          onFound={goTo}
          onAddModule={() => setEdit({ kind: 'module' })}
          onAddBo={(m) => setEdit({ kind: 'bo', module: m })}
        />

        {module && bo ? (
          <>
            <section className="cat-main" aria-label={`${bo.name} as a map`}>
              <header className="cat-main-head">
                <h2>{bo.name}</h2>
                <span className="cat-main-note">
                  {bo.components.length
                    ? `${plural(bo.components.length, 'component')} · ${bo.components.filter((c) => c.parentId !== null).length} nested`
                    : 'No components yet'}
                </span>
                <span className="cat-grow" />
                <Button size="sm" onClick={() => setEdit({ kind: 'component', bo })}>
                  + Component
                </Button>
              </header>

              {bo.components.length ? (
                <Suspense
                  fallback={
                    <div className="cat-canvas is-loading" role="status">
                      Drawing {bo.name}…
                    </div>
                  }
                >
                  <CatalogMap
                    bo={bo}
                    chosen={picked}
                    onChoose={choose}
                    onReparent={reparent}
                    onRefuse={(why) => toast(why, 'error')}
                    dark={dark}
                  />
                </Suspense>
              ) : (
                <div className="cat-canvas is-empty">
                  <EmptyNote action={<Button onClick={() => setEdit({ kind: 'component', bo })}>+ Component</Button>}>
                    {bo.name} has no components yet. The first one is what a workspace loads.
                  </EmptyNote>
                </div>
              )}
            </section>

            <Inspector
              module={module}
              bo={bo}
              component={component}
              modules={modules}
              workspaces={workspaces.data}
              onEditName={() =>
                component ? setEdit({ kind: 'component', bo, component }) : setEdit({ kind: 'bo', module, bo })
              }
              onTemplate={() => component && setTemplate(component)}
              onRemove={() =>
                component ? setRemoval({ kind: 'component', component }) : setRemoval({ kind: 'bo', bo })
              }
              onAdd={() => setEdit({ kind: 'component', bo, parentId: component?.id ?? null })}
              onOrder={(ids) => send(`/api/catalog/business-objects/${bo.id}/components/order`, 'PUT', { ids })}
              onReparent={(parentId, into) => component && reparent(component, parentId, into)}
              onMoveObject={(moduleId) => {
                send(
                  `/api/catalog/business-objects/${bo.id}`,
                  'PATCH',
                  { moduleId },
                  `Moved ${bo.name} into ${modules.find((m) => m.id === moduleId)?.name ?? 'another module'}`,
                );
                pick(moduleId, bo.id);
              }}
            />
          </>
        ) : module ? (
          <>
            <section className="cat-main" aria-label={`What is in ${module.name}`}>
              <header className="cat-main-head">
                <h2>{module.name}</h2>
                <span className="cat-main-note">
                  {module.businessObjects.length
                    ? `${plural(module.businessObjects.length, 'business object')} · choose one to see it drawn`
                    : 'No business objects yet'}
                </span>
                <span className="cat-grow" />
                <Button size="sm" onClick={() => setEdit({ kind: 'bo', module })}>
                  + Business object
                </Button>
              </header>

              {module.businessObjects.length ? (
                <div className="cat-objects">
                  {module.businessObjects.map((b) => (
                    <button type="button" key={b.id} className="cat-object" onClick={() => pick(module.id, b.id)}>
                      <span className="cat-object-name">{b.name}</span>
                      <span className="cat-object-note">
                        {b.components.length
                          ? `${plural(b.components.length, 'component')}${
                              b.components.some((c) => c.parentId !== null)
                                ? ` · ${b.components.filter((c) => c.parentId !== null).length} nested`
                                : ''
                            }`
                          : 'Nothing in it yet'}
                      </span>
                      <span className="cat-object-ready">
                        {b.components.length
                          ? `${b.components.filter(hasTemplate).length}/${b.components.length} ready`
                          : '—'}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="cat-canvas is-empty">
                  <EmptyNote
                    action={<Button onClick={() => setEdit({ kind: 'bo', module })}>+ Business object</Button>}
                  >
                    {module.name} has no business objects yet.
                  </EmptyNote>
                </div>
              )}
            </section>

            <Inspector
              module={module}
              bo={null}
              component={null}
              modules={modules}
              workspaces={workspaces.data}
              onEditName={() => setEdit({ kind: 'module', module })}
              onTemplate={() => undefined}
              onRemove={() => setRemoval({ kind: 'module', module })}
              onAdd={() => setEdit({ kind: 'bo', module })}
              onOrder={() => undefined}
              onReparent={() => undefined}
              onMoveObject={() => undefined}
            />
          </>
        ) : (
          <div className="cat-main is-blank">
            <EmptyNote action={<Button onClick={() => setEdit({ kind: 'module' })}>+ Module</Button>}>
              The catalog is empty. A module is the first thing in it.
            </EmptyNote>
          </div>
        )}
      </div>

      {edit && <EditModal edit={edit} onClose={() => setEdit(null)} />}
      {template && <TemplateModal component={template} onClose={() => setTemplate(null)} />}
      {removal && <RemoveModal removal={removal} onClose={() => setRemoval(null)} />}
    </div>
  );
}
