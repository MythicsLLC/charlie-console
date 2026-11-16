/* What a rule is written for.
 *
 * A reach is four fields of which only some matter at a time, so the two
 * things worth holding are that comparing two of them compares all four, and
 * that naming one is a lookup that can miss - a rule filed against something
 * the catalog no longer holds has no name, and the picker has to be told
 * that rather than shown an empty string.
 */

import { describe, expect, it } from 'vitest';

import type { ComponentPath } from '../../api/core';
import { ANY_COMPONENT, reachLabel, reachOf, same, type Reach } from './reach';

const reach = (over: Partial<Reach> = {}): Reach => ({
  scope: 'component',
  componentId: null,
  businessObjectId: null,
  moduleId: null,
  ...over,
});

const PATHS: ComponentPath[] = [
  {
    module: { id: 1, name: 'Core HR' },
    businessObject: { id: 5, name: 'Worker' },
    component: { id: 11, name: 'PersonName' },
  },
  {
    module: { id: 1, name: 'Core HR' },
    businessObject: { id: 6, name: 'Work Relationship' },
    component: { id: 20, name: 'Assignment' },
  },
] as unknown as ComponentPath[];

describe('comparing two reaches', () => {
  it('compares every field, not only the scope', () => {
    expect(same(reach({ componentId: 11 }), reach({ componentId: 11 }))).toBe(true);
    expect(same(reach({ componentId: 11 }), reach({ componentId: 20 }))).toBe(false);
  });

  it('tells two scopes apart even when the ids happen to agree', () => {
    // A rule for every component of business object 5 is not a rule for
    // component 5, and nothing but the scope says so.
    expect(same(reach({ scope: 'global' }), reach({ scope: 'module' }))).toBe(false);
    expect(
      same(reach({ scope: 'business_object', businessObjectId: 5 }), reach({ scope: 'module', moduleId: 5 })),
    ).toBe(false);
  });
});

describe('reading the reach a rule already has', () => {
  it('takes the four fields and nothing else off the rule', () => {
    expect(
      reachOf({
        scope: 'business_object',
        componentId: null,
        businessObjectId: 5,
        moduleId: null,
        // Anything else a rule carries is not part of its reach.
        ...({ id: 7, name: 'No blank hire date' } as object),
      } as Parameters<typeof reachOf>[0]),
    ).toEqual(reach({ scope: 'business_object', businessObjectId: 5 }));
  });
});

describe('naming a reach', () => {
  it('names every component without looking anything up', () => {
    expect(reachLabel(reach({ scope: 'global' }), [])).toEqual({ trail: '', name: ANY_COMPONENT });
  });

  it('names a module, a business object and a component, each with its own trail', () => {
    expect(reachLabel(reach({ scope: 'module', moduleId: 1 }), PATHS)).toEqual({
      trail: '',
      name: 'All components in Core HR',
    });
    expect(reachLabel(reach({ scope: 'business_object', businessObjectId: 5 }), PATHS)).toEqual({
      trail: 'Core HR › ',
      name: 'All components of Worker',
    });
    expect(reachLabel(reach({ componentId: 20 }), PATHS)).toEqual({
      trail: 'Core HR › Work Relationship › ',
      name: 'Assignment',
    });
  });

  it('returns null rather than a half-written name when the catalog has no such thing', () => {
    // A rule filed against a component that has since left the library. The
    // caller shows that it cannot be named; an empty string would read as a
    // rule with no reach at all, which is a different thing.
    expect(reachLabel(reach({ componentId: 999 }), PATHS)).toBeNull();
    expect(reachLabel(reach({ scope: 'business_object', businessObjectId: 999 }), PATHS)).toBeNull();
    expect(reachLabel(reach({ scope: 'module', moduleId: 999 }), PATHS)).toBeNull();
    expect(reachLabel(reach({ componentId: 11 }), [])).toBeNull();
  });

  it('looks a component up by its own id and not by its position', () => {
    // Two paths share a module; picking the second must not return the first.
    expect(reachLabel(reach({ componentId: 11 }), PATHS)?.name).toBe('PersonName');
  });
});
