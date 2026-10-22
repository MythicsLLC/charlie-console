/* What stands between a workspace and the cloud: which components take part
 * in a business object's .dat, and why Generate HDL cannot run yet.
 *
 * Pure, and its own module rather than part of the screen, because the
 * sentence it returns is the only guidance an analyst gets at the moment they
 * are stuck - so it is unit tested, the way `status.ts` is. */

import type { BusinessObject, Component } from '../../api/core';
import type { Journey } from '../../api/journey';
import { stateOf } from './model';

/** Whether a component takes part in its business object's output. Unsaid is
 *  in: a component is in the workspace to be loaded, and only somebody saying
 *  otherwise changes that. */
export const inFile = (journey: Journey | undefined, c: Component): boolean =>
  stateOf(journey, c.id)?.included !== false;

/** Why Generate HDL can't run yet, or undefined when it can. Only what is in
 *  the file is asked about: a component left out is not waiting on anybody. */
export function generateBlocked(
  bo: BusinessObject,
  components: Component[],
  journey: Journey | undefined,
): string | undefined {
  const ok = (c: Component) => !!stateOf(journey, c.id)?.validatedAt;
  const included = components.filter((c) => inFile(journey, c));
  if (!included.length) return `No component of ${bo.name} is in this file. Choose at least one.`;
  const missing = included.filter((c) => c.mandatory && !ok(c)).map((c) => c.name);
  // Both ways out, because only one of them is obvious. A component the
  // catalog marks mandatory is not always one this load carries, and leaving
  // it out of the file is what the gate already respects - it asks about
  // nothing that is out. Said here, so nobody reads the gate as "validate
  // something you have no data for, or never upload".
  if (missing.length)
    return `Validate the mandatory components first: ${missing.join(', ')} — or, if this load doesn't carry them, leave them out with Choose components.`;
  if (!included.some(ok)) return `Validate a component of ${bo.name} first`;
  return undefined;
}
