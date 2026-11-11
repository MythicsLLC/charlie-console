/* Choosing what the map draws: a module, then one of its business objects.
 *
 * Two levels and no more, while you are browsing. Components are the map, and
 * listing them here as well would make the sidebar the thing you read and the
 * canvas the thing you ignore.
 *
 * Searching is the exception, and has to be: a component four levels inside
 * an object nobody has opened is otherwise unreachable from this page. A
 * search looks through every level and offers the components it finds as
 * results of their own, each with the trail to it - so finding one is a
 * search, and opening one is still two deliberate choices.
 *
 * Collapsed, it is a rail: the map takes the width back and the one control
 * left is the one that brings the sidebar out again. The choice is kept in
 * localStorage, the way the console's own navigation keeps its collapse.
 */

import { Button, cx, EmptyNote, IconButton } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { hasTemplate, type BusinessObject, type Component, type Module } from '../../api/core';
import { plural } from '../../lib/format';

/** A component a search turned up, with where it lives. */
export interface Found {
  module: Module;
  bo: BusinessObject;
  component: Component;
}

export interface CatalogSidebarProps {
  modules: Module[];
  moduleId: number | null;
  boId: number | null;
  collapsed: boolean;
  onToggle: () => void;
  onPick: (moduleId: number, boId: number | null) => void;
  onFound: (found: Found) => void;
  onAddModule: () => void;
  onAddBo: (module: Module) => void;
}

const ready = (bo: BusinessObject): number => bo.components.filter(hasTemplate).length;

export function CatalogSidebar({
  modules,
  moduleId,
  boId,
  collapsed,
  onToggle,
  onPick,
  onFound,
  onAddModule,
  onAddBo,
}: CatalogSidebarProps) {
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();

  /* A match on a module keeps all of its objects; a match on an object keeps
     the module it is in, so the row can still be reached. */
  const shown = useMemo(() => {
    if (!needle) return modules;
    return modules
      .map((m) => {
        if (m.name.toLowerCase().includes(needle)) return m;
        const objects = m.businessObjects.filter((b) => b.name.toLowerCase().includes(needle));
        return objects.length ? { ...m, businessObjects: objects } : null;
      })
      .filter((m): m is Module => m !== null);
  }, [modules, needle]);

  /** Components whose name matches, wherever in the catalog they are. */
  const found = useMemo((): Found[] => {
    if (!needle) return [];
    return modules.flatMap((module) =>
      module.businessObjects.flatMap((bo) =>
        bo.components
          .filter((c) => c.name.toLowerCase().includes(needle))
          .map((component) => ({ module, bo, component })),
      ),
    );
  }, [modules, needle]);

  if (collapsed) {
    return (
      <nav className="cat-side is-rail" aria-label="Modules and business objects">
        <IconButton className="icon-btn-sm" label="Show the catalog" onClick={onToggle}>
          ›
        </IconButton>
      </nav>
    );
  }

  return (
    <nav className="cat-side" aria-label="Modules and business objects">
      <div className="cat-side-head">
        <label className="visually-hidden" htmlFor="cat_find">
          Search the catalog
        </label>
        <input
          id="cat_find"
          className="cat-search"
          type="search"
          value={find}
          placeholder="Search…"
          onChange={(e) => setFind(e.target.value)}
        />
        <IconButton className="icon-btn-sm" label="New module" onClick={onAddModule}>
          +
        </IconButton>
        <IconButton className="icon-btn-sm" label="Hide the catalog" onClick={onToggle}>
          ‹
        </IconButton>
      </div>

      <div className="cat-side-list">
        {shown.map((m) => {
          const all = m.businessObjects.flatMap((b) => b.components);
          const open = m.id === moduleId || !!needle;
          return (
            <section key={m.id} className={cx('cat-mod', open && 'is-open')}>
              <button
                type="button"
                className={cx('cat-mod-row', m.id === moduleId && boId === null && 'is-chosen')}
                aria-expanded={open}
                aria-current={m.id === moduleId && boId === null ? 'true' : undefined}
                onClick={() => onPick(m.id, null)}
              >
                <span className="cat-twist" aria-hidden="true">
                  {open ? '▾' : '▸'}
                </span>
                <span className="cat-mod-name">{m.name}</span>
                <span className="cat-side-count">
                  {all.length ? `${all.filter(hasTemplate).length}/${all.length}` : '—'}
                </span>
              </button>

              {open && (
                <div className="cat-bos">
                  {m.businessObjects.map((b) => (
                    <button
                      type="button"
                      key={b.id}
                      className={cx('cat-bo-row', b.id === boId && 'is-chosen')}
                      aria-current={b.id === boId ? 'true' : undefined}
                      onClick={() => onPick(m.id, b.id)}
                    >
                      <span className="cat-bo-name">{b.name}</span>
                      <span className="cat-side-count">
                        {b.components.length ? `${ready(b)}/${b.components.length}` : 'empty'}
                      </span>
                    </button>
                  ))}
                  {!m.businessObjects.length && (
                    <p className="cat-side-empty">
                      Nothing in {m.name} yet.{' '}
                      <Button size="sm" onClick={() => onAddBo(m)}>
                        + Business object
                      </Button>
                    </p>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {found.length > 0 && (
          <section className="cat-found" aria-label="Components found">
            <h3 className="cat-found-head">Components</h3>
            {found.map((hit) => (
              <button type="button" key={hit.component.id} className="cat-found-row" onClick={() => onFound(hit)}>
                <span className="cat-found-name">{hit.component.name}</span>
                <span className="cat-found-trail">
                  {hit.module.name} › {hit.bo.name}
                </span>
              </button>
            ))}
          </section>
        )}

        {!shown.length && !found.length && (
          <EmptyNote>{needle ? `Nothing matches “${find.trim()}”.` : 'No modules yet.'}</EmptyNote>
        )}
      </div>

      <footer className="cat-side-foot">
        <span className="cat-side-note">
          {plural(modules.length, 'module')} ·{' '}
          {plural(
            modules.reduce((n, m) => n + m.businessObjects.length, 0),
            'business object',
          )}
        </span>
      </footer>
    </nav>
  );
}
