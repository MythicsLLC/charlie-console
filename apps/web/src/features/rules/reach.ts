/* What a rule is written for, as a value the picker hands back and the API
 * layer sends on: one component, every component under a business object,
 * every component under a module, or any component at all. */

import type { ComponentPath, RuleScope } from '../../api/core';

export interface Reach {
  scope: RuleScope;
  componentId: number | null;
  businessObjectId: number | null;
  moduleId: number | null;
}

export const ANY_COMPONENT = 'All components';

export function same(a: Reach, b: Reach): boolean {
  return (
    a.scope === b.scope &&
    a.componentId === b.componentId &&
    a.businessObjectId === b.businessObjectId &&
    a.moduleId === b.moduleId
  );
}

/** The reach a rule already has, as the picker reads it. */
export function reachOf(rule: {
  scope: RuleScope;
  componentId: number | null;
  businessObjectId: number | null;
  moduleId: number | null;
}): Reach {
  return {
    scope: rule.scope,
    componentId: rule.componentId,
    businessObjectId: rule.businessObjectId,
    moduleId: rule.moduleId,
  };
}

/** What a reach is called, split so the trail can be dimmed beside the name. */
export function reachLabel(reach: Reach, entries: ComponentPath[]): { trail: string; name: string } | null {
  if (reach.scope === 'global') return { trail: '', name: ANY_COMPONENT };
  if (reach.scope === 'module') {
    const found = entries.find((e) => e.module.id === reach.moduleId);
    if (!found) return null;
    return { trail: '', name: `All components in ${found.module.name}` };
  }
  if (reach.scope === 'business_object') {
    const found = entries.find((e) => e.businessObject.id === reach.businessObjectId);
    if (!found) return null;
    return {
      trail: `${found.module.name} › `,
      name: `All components of ${found.businessObject.name}`,
    };
  }
  const found = entries.find((e) => e.component.id === reach.componentId);
  if (!found) return null;
  return {
    trail: `${found.module.name} › ${found.businessObject.name} › `,
    name: found.component.name,
  };
}
