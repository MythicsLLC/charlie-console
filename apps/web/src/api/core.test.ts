/* What the console asks the server for, where the asking is arithmetic
 * rather than a request. */

import { describe, expect, it } from 'vitest';

import { rulesExportName, rulesExportUrl, rulesSheetName, rulesSheetUrl } from './core';

describe('the name a rule file is downloaded under', () => {
  it('is the one the server sends, built the same way', () => {
    // Said in both places on purpose: a browser prefers a same-origin link's
    // own name, so a header dropped between here and it cannot leave the
    // file called after the URL - `export`, with a guessed extension.
    expect(rulesExportName(3, new Date(2026, 10, 20))).toBe('charlie-rules-3-2026-11-20.json');
  });

  it('pads the month and the day, so a folder of them sorts by date', () => {
    expect(rulesExportName(1, new Date(2027, 0, 5))).toBe('charlie-rules-1-2027-01-05.json');
  });
});

describe('the link the file comes down', () => {
  it('names every rule it is asking for', () => {
    expect(rulesExportUrl([4, 9])).toContain('ids=4&ids=9');
  });
});

/* The other file the library leaves as: a spreadsheet for the person who has
 * to test what is in it, rather than JSON for the console at the other end. */
describe('the library as a spreadsheet', () => {
  it('is named the same way, with the extension that says which file it is', () => {
    expect(rulesSheetName(312, new Date(2026, 11, 17))).toBe('charlie-rules-312-2026-12-17.xlsx');
  });

  it('asks for the whole library when no rules are named, because a tracker is of all of it', () => {
    expect(rulesSheetUrl()).toMatch(/\/api\/rules\/export\.xlsx$/);
    expect(rulesSheetUrl([])).toMatch(/\/api\/rules\/export\.xlsx$/);
  });

  it('names the ticked rules where some are ticked', () => {
    expect(rulesSheetUrl([4, 9])).toContain('ids=4&ids=9');
  });
});
