/* The SQL a rule's box holds: cut into pieces to render, and read back out.
 *
 * The round trip is what matters. A chip is one object in the box and eleven
 * characters on the way to the server, and a query that goes in has to come
 * out the same - newlines, wildcard and all - or an author's rule is not the
 * rule that gets saved. */

import { describe, expect, it } from 'vitest';

import { pieces, serialize, WILDCARD } from './sqlText';

/** A box filled the way `render` fills one: text nodes and chip spans. */
function box(sql: string): HTMLElement {
  const root = document.createElement('div');
  for (const piece of pieces(sql)) {
    if (!piece.chip) {
      root.append(document.createTextNode(piece.text));
      continue;
    }
    const chip = document.createElement('span');
    chip.dataset.token = WILDCARD;
    chip.textContent = WILDCARD;
    root.append(chip);
  }
  return root;
}

describe('the wildcard in a query', () => {
  it('is a piece of its own, wherever it appears', () => {
    expect(pieces('SELECT 1 FROM {component} x')).toEqual([
      { text: 'SELECT 1 FROM ', chip: false },
      { text: WILDCARD, chip: true },
      { text: ' x', chip: false },
    ]);
    expect(pieces('{component}')).toEqual([{ text: WILDCARD, chip: true }]);
    expect(pieces('SELECT 1')).toEqual([{ text: 'SELECT 1', chip: false }]);
    expect(pieces('')).toEqual([]);
  });

  it('is recognised however it was typed, and normalised when it is', () => {
    expect(pieces('FROM { Component }')).toEqual([
      { text: 'FROM ', chip: false },
      { text: WILDCARD, chip: true },
    ]);
  });

  it('is two chips when the query names it twice', () => {
    const found = pieces('FROM {component} a JOIN {component} b ON true');
    expect(found.filter((p) => p.chip)).toHaveLength(2);
  });
});

describe('reading a box back out', () => {
  it('gives back exactly what went in', () => {
    for (const sql of [
      'SELECT line_number\nFROM {component}\nWHERE last_name IS NULL',
      'SELECT 1',
      '{component}',
      '',
    ]) {
      expect(serialize(box(sql))).toBe(sql);
    }
  });

  it('spells a chip as the wildcard, whatever it says on screen', () => {
    const root = document.createElement('div');
    const chip = document.createElement('span');
    chip.dataset.token = WILDCARD;
    chip.textContent = 'the component'; // what a reader sees, not what it is
    root.append(document.createTextNode('FROM '), chip);
    expect(serialize(root)).toBe(`FROM ${WILDCARD}`);
  });

  it('reads the blocks and breaks a browser leaves behind as newlines', () => {
    const root = document.createElement('div');
    root.append(document.createTextNode('SELECT 1'));
    const br = document.createElement('br');
    root.append(br, document.createTextNode('FROM staging'));
    expect(serialize(root)).toBe('SELECT 1\nFROM staging');

    // Enter in a contenteditable: a new block, and an empty one is a block
    // holding a lone <br> - which must count once, not twice.
    const blocks = document.createElement('div');
    blocks.append(document.createTextNode('SELECT 1'));
    const empty = document.createElement('div');
    empty.append(document.createElement('br'));
    const second = document.createElement('div');
    second.append(document.createTextNode('FROM staging'));
    blocks.append(empty, second);
    expect(serialize(blocks)).toBe('SELECT 1\n\nFROM staging');
  });
});
