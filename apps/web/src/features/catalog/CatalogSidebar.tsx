/* Choosing what the map draws: a module, then one of its business objects.
 *
 * Two levels and no more. Components are not in here - they are the map, and
 * listing them twice would make the sidebar the thing you read and the canvas
 * the thing you ignore. What each row does carry is how much of it is ready,
 * so an object still waiting on templates is visible before it is opened.
 */

import { Button, cx, EmptyNote, IconButton } from '@charlie/ui';
import { useMemo, useState } from 'react';

import { hasTemplate, type BusinessObject, type Module } from '../../api/core';
import { plural } from '../../lib/format';

export interface CatalogSidebarProps {
  modules: Module[];
  moduleId: number | null;
  boId: number | null;
  onPick: (moduleId: number, boId: number | null) => void;
  onAddModule: () => void;
  onAddBo: (module: Module) => void;
}

const ready = (bo: BusinessObject): number => bo.components.filter(hasTemplate).length;

export function CatalogSidebar({ modules, moduleId, boId, onPick, onAddModule, onAddBo }: CatalogSidebarProps) {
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

  return (
    <nav className="cat-side" aria-label="Modules and business objects">
      <div className="cat-side-head">
        <label className="visually-hidden" htmlFor="cat_find">
          Search modules and business objects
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
      </div>

      <div className="cat-side-list">
        {shown.map((m) => {
          const components = m.businessObjects.flatMap((b) => b.components);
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
                  {components.length ? `${components.filter(hasTemplate).length}/${components.length}` : '—'}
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

        {!shown.length && <EmptyNote>{needle ? `Nothing matches “${find.trim()}”.` : 'No modules yet.'}</EmptyNote>}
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
