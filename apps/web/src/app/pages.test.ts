import { describe, expect, it } from 'vitest';

import { RESERVED } from '../lib/shortcuts';
import { goKeys, homeFor, navSections, pagesFor } from './pages';

const labels = (role: 'admin' | 'analyst' | 'customer') => pagesFor(role).map((p) => p.label(role));

describe('pages per role (§B3 navigation table)', () => {
  it('gives administrators everything but the customer dashboard', () => {
    expect(labels('admin')).toEqual([
      'Overview',
      'Workspaces',
      'Run history',
      'Audit',
      'Logs',
      'Rule library',
      'Report Library',
      'Data collection templates',
      'HDL Library',
      'Pods',
      'Users',
      'AI assistant',
    ]);
  });

  it('gives analysts their workspaces, libraries except HDL, and pods', () => {
    expect(labels('analyst')).toEqual([
      'My workspaces',
      'Run history',
      'Audit',
      'Logs',
      'Rule library',
      'Report Library',
      'Data collection templates',
      'Pods',
    ]);
  });

  it('gives customers only the dashboard', () => {
    expect(labels('customer')).toEqual(['Dashboard']);
  });

  it('lands each role on its first page', () => {
    expect(homeFor('admin')).toBe('/overview');
    expect(homeFor('analyst')).toBe('/workspaces');
    expect(homeFor('customer')).toBe('/dashboard');
  });
});

describe('navSections', () => {
  it('groups consecutive pages and labels groups when there are several', () => {
    const { sections, showLabels } = navSections('admin');
    expect(showLabels).toBe(true);
    expect(sections.map((s) => s.group)).toEqual([null, 'Workspace', 'Libraries', 'Administration']);
  });

  it('drops labels for a single flat list', () => {
    const { sections, showLabels } = navSections('customer');
    expect(showLabels).toBe(false);
    expect(sections).toHaveLength(1);
  });
});

describe('crumbs', () => {
  it('names the upload a log belongs to', () => {
    const logs = pagesFor('admin').find((p) => p.id === 'logs');
    expect(logs?.crumb('admin', { uploadId: '12' })).toEqual(['Logs', 'Upload #12']);
    expect(logs?.crumb('admin', {})).toEqual(['Logs']);
  });
});

describe('the letters g goes by', () => {
  it('gives each of an administrator’s pages its own, by its label', () => {
    expect(goKeys('admin').map((p) => `${p.key} ${p.label}`)).toEqual([
      'o Overview',
      'w Workspaces',
      'r Run history',
      'a Audit',
      'l Logs',
      // Its initials are both taken by the pages above it, so it falls back
      // to the next free letter of its own name.
      'u Rule library',
      'e Report Library',
      'd Data collection templates',
      'h HDL Library',
      'p Pods',
      's Users',
      'i AI assistant',
    ]);
  });

  it('reads the label this role actually sees', () => {
    // The analyst's workspaces page is called "My workspaces", so m is what
    // the card offers - the letter is never a guess, it is on the card.
    expect(goKeys('analyst').find((p) => p.path === '/workspaces')?.key).toBe('m');
    expect(goKeys('customer')).toEqual([{ key: 'd', label: 'Dashboard', path: '/dashboard' }]);
  });

  it('never hands out a letter twice, nor one the shell keeps', () => {
    for (const role of ['admin', 'analyst', 'customer'] as const) {
      const keys = goKeys(role).map((p) => p.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys.filter((k) => RESERVED.has(k))).toEqual([]);
      // Every page this role has in the sidebar is reachable.
      expect(keys).toHaveLength(pagesFor(role).length);
    }
  });
});
