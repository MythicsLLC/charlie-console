import { describe, expect, it } from 'vitest';

import { homeFor, navSections, pagesFor } from './pages';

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
