/* What stands between a workspace and the cloud.
 *
 * The .dat is built from validated components, and a business object whose
 * mandatory ones are not validated cannot be generated - so this sentence is
 * the only guidance an analyst gets at the moment they are stuck. It has to
 * name both ways on, because "mandatory" is the catalog's word about the
 * object, not about this load: a component this customer does not carry is
 * left out of the file instead, which the gate already allows for and nobody
 * would guess. */

import { describe, expect, it } from 'vitest';

import { generateBlocked } from './datGate';
import type { BusinessObject, Component } from '../../api/core';
import type { Journey } from '../../api/journey';

const component = (id: number, name: string, mandatory: boolean): Component => ({
  id,
  name,
  mandatory,
  parentId: null,
  workspaceCount: 1,
  ruleCount: 0,
  attributeCount: 4,
  template: null,
});

const WORKER = component(10, 'Worker', true);
const PERSON_NAME = component(11, 'PersonName', true);
const PASSPORT = component(12, 'PersonPassport', false);
const ALL = [WORKER, PERSON_NAME, PASSPORT];
const BO: BusinessObject = { id: 5, name: 'Worker', components: ALL };

/** A journey where the named components are validated, and the named ones
 *  are left out of this file. */
function journey(validated: Component[], out: Component[] = []): Journey {
  return {
    components: ALL.map((c) => ({
      componentId: c.id,
      validatedAt: validated.includes(c) ? new Date().toISOString() : null,
      included: !out.includes(c),
    })),
  } as unknown as Journey;
}

describe('generating the .dat', () => {
  it('waits for a mandatory component, and says what else can be done about it', () => {
    const blocked = generateBlocked(BO, ALL, journey([WORKER]));
    expect(blocked).toContain('PersonName');
    // The way out nobody guesses.
    expect(blocked).toContain('Choose components');
  });

  it('does not wait for one this load leaves out', () => {
    // PersonName is mandatory in the catalog and out of this file, so it is
    // not waiting on anybody - which is exactly the case people get stuck on.
    expect(generateBlocked(BO, ALL, journey([WORKER], [PERSON_NAME]))).toBeUndefined();
  });

  it('never waits for a component that was never mandatory', () => {
    expect(generateBlocked(BO, ALL, journey([WORKER, PERSON_NAME]))).toBeUndefined();
  });

  it('needs something validated, even with nothing mandatory left', () => {
    const blocked = generateBlocked(BO, [PASSPORT], journey([]));
    expect(blocked).toBe('Validate a component of Worker first');
  });

  it('needs something in the file at all', () => {
    expect(generateBlocked(BO, ALL, journey([WORKER], ALL))).toContain('Choose at least one');
  });
});
