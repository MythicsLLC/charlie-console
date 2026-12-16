/* Filing three hundred rules under the catalog they are written against. */

import { describe, expect, it } from 'vitest';

import type { ComponentPath, Module, Rule } from '../../api/core';
import { groupRules } from './grouping';

const BASE: Rule = {
  id: 1,
  name: 'A rule',
  description: '',
  scope: 'component',
  kind: '',
  componentId: 10,
  businessObjectId: null,
  moduleId: null,
  sql: '',
  binds: [],
  severity: 'error',
  includeInDat: false,
  reason: '',
  generatedBy: 'manual',
  status: 'approved',
  authorId: 7,
  authorName: 'priya',
  reviewedBy: '',
  reviewNote: '',
  testedAt: null,
  testedBy: '',
  testedWorkspaceId: null,
  testedWorkspaceName: '',
  usage: 0,
  updatedAt: '2026-10-01T09:00:00Z',
};
const rule = (over: Partial<Rule>): Rule => ({ ...BASE, ...over });

const CORE: Module = {
  id: 1,
  name: 'Core HR',
  businessObjects: [
    {
      id: 5,
      name: 'Worker',
      components: [
        {
          id: 10,
          name: 'PersonName',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
        {
          id: 11,
          name: 'Address',
          mandatory: false,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
    {
      id: 6,
      name: 'Assignment',
      components: [
        {
          id: 20,
          name: 'WorkTerms',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
  ],
};
const PAYROLL: Module = {
  id: 2,
  name: 'Payroll',
  businessObjects: [
    {
      id: 7,
      name: 'Element',
      components: [
        {
          id: 30,
          name: 'ElementEntryValue',
          mandatory: true,
          parentId: null,
          workspaceCount: 1,
          ruleCount: 1,
          attributeCount: 4,
          template: null,
        },
      ],
    },
  ],
};
const ENTRIES: ComponentPath[] = [CORE, PAYROLL].flatMap((module) =>
  module.businessObjects.flatMap((businessObject) =>
    businessObject.components.map((component) => ({ module, businessObject, component })),
  ),
);

describe('the rules under their headings', () => {
  const LIBRARY: Rule[] = [
    rule({ id: 1, name: 'On PersonName', componentId: 10 }),
    rule({ id: 2, name: 'On ElementEntryValue', componentId: 30 }),
    rule({ id: 3, name: 'All of Worker', scope: 'business_object', businessObjectId: 5, componentId: null }),
    rule({ id: 4, name: 'All of Core HR', scope: 'module', moduleId: 1, componentId: null }),
    rule({ id: 5, name: 'Everywhere', scope: 'global', componentId: null }),
    rule({ id: 6, name: 'On Address', componentId: 11 }),
    rule({ id: 7, name: 'On WorkTerms', componentId: 20 }),
  ];
  const groups = groupRules(LIBRARY, ENTRIES);
  const said = groups.map((g) => [g.trail, g.name, g.rules.map((r) => r.name)] as const);

  it('never names a part of the catalog twice in one heading', () => {
    // The trail is what is above the heading: "Core HR › Worker › All of
    // Worker" says Worker twice, so a heading that is the whole of a thing
    // carries only what is above that thing.
    const worker = groups.find((g) => g.name === 'All of Worker');
    expect([worker?.trail, worker?.name]).toEqual(['Core HR', 'All of Worker']);
  });

  it('reads down the catalog, broadest first at every turn', () => {
    // Everything, then Core HR's own rules, then its objects in order with
    // each object's own rules above its components' - which is how somebody
    // reading "what do we check on Worker" wants it, because a rule on all
    // of Worker runs on PersonName too.
    expect(said).toEqual([
      ['', 'Every component', ['Everywhere']],
      ['', 'All of Core HR', ['All of Core HR']],
      ['Core HR › Assignment', 'WorkTerms', ['On WorkTerms']],
      ['Core HR', 'All of Worker', ['All of Worker']],
      ['Core HR › Worker', 'Address', ['On Address']],
      ['Core HR › Worker', 'PersonName', ['On PersonName']],
      ['Payroll › Element', 'ElementEntryValue', ['On ElementEntryValue']],
    ]);
  });

  it('files every rule exactly once, where it is written', () => {
    // A rule for all of Worker is not copied into each of Worker's
    // components: it is one rule, and it is filed at Worker.
    expect(groups.flatMap((g) => g.rules.map((r) => r.id)).sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('gives every heading a key of its own', () => {
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it('keeps the order the rules arrived in inside a heading', () => {
    // Whatever the table is sorted by, the cards are in the same order, so
    // switching views never reshuffles what somebody was reading.
    const three = [rule({ id: 1, name: 'Zed' }), rule({ id: 2, name: 'Ash' }), rule({ id: 3, name: 'Mid' })];
    expect(groupRules(three, ENTRIES)[0]?.rules.map((r) => r.name)).toEqual(['Zed', 'Ash', 'Mid']);
  });

  it('has no headings when there are no rules', () => {
    expect(groupRules([], ENTRIES)).toEqual([]);
  });
});
