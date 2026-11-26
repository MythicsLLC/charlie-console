/* The written-down keys: that they describe pages that exist, and that no
 * page is given the same key twice. What they say each key does is prose and
 * cannot be checked here - the reference shows this page's live keys above
 * the written ones, which is where a page that had grown a key quietly would
 * show up. */

import { describe, expect, it } from 'vitest';

import { PAGES } from '../app/pages';
import { KEYMAP, writtenFor } from './keymap';
import { RESERVED } from './shortcuts';

describe('the written keyboard', () => {
  it('describes pages the console has', () => {
    const ids = new Set(PAGES.map((p) => p.id));
    for (const page of KEYMAP) {
      if (page.pageId !== null) expect(ids, page.where).toContain(page.pageId);
      expect(page.where.trim()).not.toBe('');
      expect(page.notes.length).toBeGreaterThan(0);
    }
  });

  it('names each page once, and each of its keys once', () => {
    const wheres = KEYMAP.map((p) => p.where);
    expect(new Set(wheres).size).toBe(wheres.length);
    for (const page of KEYMAP) {
      const pressed = page.notes.map((n) => n.press);
      expect(new Set(pressed).size, page.where).toBe(pressed.length);
      for (const note of page.notes) {
        expect(note.does.trim(), `${page.where} ${note.press}`).not.toBe('');
        // Lowercase, and never one the shell keeps: a page's keys are the
        // page's (`lib/shortcuts`).
        expect(note.press, page.where).toBe(note.press.toLowerCase());
        expect(RESERVED.has(note.press), `${page.where} ${note.press}`).toBe(false);
      }
    }
  });

  it('covers every page that has keys of its own', () => {
    // The pages with none are listed here rather than left to be noticed:
    // adding a key to one of them means adding it to the reference too.
    const covered = new Set(KEYMAP.map((p) => p.pageId));
    expect([...PAGES].filter((p) => !covered.has(p.id)).map((p) => p.id)).toEqual([]);
  });
});

describe('what the reference offers an account', () => {
  it('leaves out pages it cannot open', () => {
    const analyst = writtenFor('analyst').map((p) => p.where);
    expect(analyst).toContain('Rule library');
    expect(analyst).toContain('A workspace you have opened');
    // An analyst has no Users, no HDL Library, no AI assistant and no
    // Overview: keys for them would be keys to a page they never reach.
    expect(analyst).not.toContain('Users');
    expect(analyst).not.toContain('HDL Library');
    expect(analyst).not.toContain('AI assistant');
    expect(analyst).not.toContain('Overview');

    // A customer has the one page, and does not open workspaces at all.
    expect(writtenFor('customer').map((p) => p.where)).toEqual(['Dashboard']);
  });

  it('leaves out the page being looked at, which answers for itself', () => {
    expect(writtenFor('admin', 'rules').map((p) => p.where)).not.toContain('Rule library');
    expect(writtenFor('admin').map((p) => p.where)).toContain('Rule library');
  });
});
