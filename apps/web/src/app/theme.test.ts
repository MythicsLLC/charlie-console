import { describe, expect, it } from 'vitest';

import { applyTheme, effectiveTheme, toggled } from './theme';

describe('theme', () => {
  it('follows the system until the user chooses', () => {
    expect(effectiveTheme(null, true)).toBe('dark');
    expect(effectiveTheme(null, false)).toBe('light');
    expect(effectiveTheme('light', true)).toBe('light');
  });

  it('toggles away from what is showing', () => {
    expect(toggled(null, true)).toBe('light');
    expect(toggled(null, false)).toBe('dark');
    expect(toggled('dark', false)).toBe('light');
  });

  it('sets data-theme only for an explicit choice', () => {
    const root = document.createElement('html');
    applyTheme('dark', root);
    expect(root.getAttribute('data-theme')).toBe('dark');
    applyTheme(null, root);
    expect(root.hasAttribute('data-theme')).toBe(false);
  });
});
