/* App shell (§B3): sidebar on the right, top bar with the breadcrumb, content
 * scrolling underneath. Rendered only for a signed-in account. */

import { cx, IconButton, useToast } from '@charlie/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatches, useNavigate } from 'react-router';

import { useSetTheme, useSignOut, type Me } from '../api/auth';
import { BrandLogo } from './BrandLogo';
import { KeyboardReference } from '../lib/KeyboardReference';
import { clearWork } from '../lib/liveWork';
import type { ShellKeys } from '../lib/shortcuts';
import { ShortcutsProvider } from '../lib/ShortcutsProvider';
import { CrumbProvider, useCrumbOverride } from './crumbs';
import { LiveIsland } from './LiveIsland';
import { PageTitle } from './PageTitle';
import { goKeys, homeFor, navSections, ROLE_NAMES, type PageDef } from './pages';
import { Search } from './Search';
import { applyTheme, effectiveTheme, toggled, useSystemDark } from './theme';

const NAV_KEY = 'charlie-nav-collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_KEY) === '1';
  } catch {
    return false;
  }
}

export interface RouteHandle {
  page: PageDef;
}

function Breadcrumb({ me }: { me: Me }) {
  const matches = useMatches();
  const match = [...matches].reverse().find((m) => (m.handle as RouteHandle | undefined)?.page);
  const handle = match?.handle as RouteHandle | undefined;
  const override = useCrumbOverride();
  const parts = override ?? (handle ? handle.page.crumb(me.role, match?.params ?? {}) : []);
  return (
    <nav aria-label="Breadcrumb">
      <ol className="breadcrumb">
        <li className="breadcrumb-home" aria-hidden="true">
          ⌂
        </li>
        {parts.map((part, i) => (
          <li key={i} className="breadcrumb-item">
            {i > 0 && (
              <span className="breadcrumb-sep" aria-hidden="true">
                ›
              </span>
            )}
            {i === parts.length - 1 ? <b aria-current="page">{part}</b> : <span>{part}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Shell({ me }: { me: Me }) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const systemDark = useSystemDark();
  const setTheme = useSetTheme();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const toast = useToast();
  const { sections, showLabels } = navSections(me.role);
  const dark = effectiveTheme(me.theme, systemDark) === 'dark';
  // Where `g` can go: this role's sidebar, with a letter each.
  const places = useMemo(() => goKeys(me.role), [me.role]);

  useEffect(() => applyTheme(me.theme), [me.theme]);

  function toggleNav() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(NAV_KEY, next ? '1' : '0');
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  }

  function toggleTheme() {
    setTheme.mutate(toggled(me.theme, systemDark), {
      onError: (err) => toast(err.message, 'error'),
    });
  }

  function handleSignOut() {
    // Including the record of what Oracle is doing: the push carries on, but
    // it is not the next account's business, and the pushes it can read are
    // its own (`api/uploads` answers nothing else).
    clearWork();
    signOut.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) });
  }

  /* What the console itself answers to, wherever you are: the sidebar's
     pages under `g`, and its own two controls as capitals. Built once and
     read twice - the listener presses them, and the sidebar's reference
     lists them. */
  const keyboard: ShellKeys = {
    places,
    go: (path) => navigate(path),
    actions: [
      { key: 'T', label: dark ? 'Switch to light theme' : 'Switch to dark theme', run: toggleTheme },
      { key: 'N', label: collapsed ? 'Show navigation' : 'Hide navigation', run: toggleNav },
    ],
  };

  /* Where a keyboard lands when the page changes.

     Following a link in a single-page app moves nothing: the focus stays on
     a link that has been replaced, and a screen reader goes on reading the
     page that has gone. So the content gets the focus, once per arrival -
     and the first load is left alone, because the browser has just put the
     focus where it belongs and taking it is how a page steals the keyboard
     from somebody who was already typing.

     On `.content` rather than the heading: it is the top of what arrived,
     so the next Tab is the page's first control rather than its second. */
  const content = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const landed = useRef(pathname);
  useEffect(() => {
    if (pathname === landed.current) return;
    landed.current = pathname;
    content.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <CrumbProvider>
      {/* The page's own keys, listened for once here rather than once per
          page (`lib/shortcuts`). The shell's own two are capitals, so that
          neither can ever be what a page meant by `t` or `n`. */}
      <ShortcutsProvider shell={keyboard}>
        <div className={cx('shell', collapsed && 'nav-collapsed')}>
          {/* First in the tab order, and the only way past a sidebar of
              twelve links, a breadcrumb, a search box and three buttons -
              twenty stops between the keyboard and the page, on every page
              (WCAG 2.4.1, Bypass Blocks). Seen only when it has the focus. */}
          <a className="skip-link" href="#content">
            Skip to the page
          </a>
          {/* Hidden, the sidebar is `inert`: out of the tab order and out of
              the accessibility tree, in one word and for everything in it.
              It used to be `aria-hidden` with a `tabIndex` of -1 on each
              control, which is the same thing said four times and missed
              the wordmark - so a keyboard landed on a link that screen
              readers had been told was not there. */}
          <aside className="sidebar" inert={collapsed}>
            <div className="brand">
              {/* A wordmark in the corner promises a way back, so it is one:
                  this role's home page, the same place `homeFor` sends anyone
                  who lands somewhere they may not open. */}
              <Link className="brand-home" to={homeFor(me.role)} aria-label="charlie home">
                <BrandLogo />
              </Link>
            </div>
            <nav className="nav" aria-label="Main">
              {sections.map((section, i) => {
                const labelled = showLabels && section.group;
                const labelId = `nav-group-${i}`;
                return (
                  <div
                    key={section.group ?? `top-${i}`}
                    className="nav-group"
                    role={labelled ? 'group' : undefined}
                    aria-labelledby={labelled ? labelId : undefined}
                  >
                    {labelled && (
                      <div className="nav-group-label" id={labelId}>
                        {section.group}
                      </div>
                    )}
                    {section.pages.map((page) => {
                      // Capitalised so JSX reads it as a component and not a tag.
                      const Icon = page.icon;
                      return (
                        <NavLink
                          key={page.id}
                          to={page.path}
                          className={({ isActive }) => cx('nav-item', isActive && 'active')}
                        >
                          <span className="nav-icon">
                            {/* Decorative: the label beside it says where this goes. */}
                            <Icon size={18} />
                          </span>
                          {page.label(me.role)}
                        </NavLink>
                      );
                    })}
                  </div>
                );
              })}
            </nav>
            <div className="sidebar-foot">
              <div className="account">
                <div className="avatar" aria-hidden="true">
                  {(me.displayName || me.username || '?').charAt(0).toUpperCase()}
                </div>
                <div className="account-meta">
                  <span className="account-name">{me.displayName}</span>
                  <span className="account-role">{ROLE_NAMES[me.role]}</span>
                </div>
              </div>
              {/* The way in for anybody who has not pressed `?` - which is
                  anybody who does not already know the console has keys. */}
              <KeyboardReference shell={keyboard} role={me.role} />
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-block sign-out"
                onClick={handleSignOut}
                disabled={signOut.isPending}
              >
                Sign out
              </button>
            </div>
          </aside>

          <div className="main">
            <header className="topbar">
              <div className="topbar-left">
                <Breadcrumb me={me} />
              </div>
              {/* Between where you are and what you can do to this page: the
                one control that is about none of them, and the only one on
                every page whatever the page is. */}
              <Search me={me} />
              <div className="topbar-actions">
                <span className={cx('role-chip', me.role)}>{ROLE_NAMES[me.role]}</span>
                <IconButton label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggleTheme}>
                  {dark ? '☀' : '🌙'}
                </IconButton>
                <IconButton
                  label={collapsed ? 'Show navigation' : 'Hide navigation'}
                  aria-expanded={!collapsed}
                  onClick={toggleNav}
                >
                  ☰
                </IconButton>
              </div>
            </header>
            {/* `tabIndex={-1}`: not a tab stop, but somewhere the skip
                link and the arrival above can put the focus. */}
            <main className="content" id="content" ref={content} tabIndex={-1}>
              <Outlet />
            </main>
            {/* Beside the Outlet, not inside it: what Oracle is still doing
                is followed from here, so it goes on being followed while the
                page inside is replaced. It draws nothing itself. */}
            <LiveIsland />
          </div>

          {/* The tab's name, and the one line a screen reader hears on
              arriving somewhere new. Draws nothing anybody can see. */}
          <PageTitle me={me} />
        </div>
      </ShortcutsProvider>
    </CrumbProvider>
  );
}
