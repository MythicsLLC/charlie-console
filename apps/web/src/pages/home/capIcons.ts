/* The capability cards name their icon in `content.ts`, and this is the only
 * place that turns one of those names into a glyph. They come from the house
 * set (`packages/ui/src/icons.tsx`), which is the same set the console's own
 * sidebar is drawn with, so a capability on the front page carries the mark
 * the page it names carries inside.
 *
 * It is its own module rather than a second export of `sections.tsx` because
 * a file that exports both components and constants loses fast refresh.
 */

import {
  AiIcon,
  AuditIcon,
  HdlLibraryIcon,
  PodsIcon,
  ReportsIcon,
  RulesIcon,
  RunsIcon,
  WorkspaceIcon,
  type IconProps,
} from '@charlie/ui';
import type { ComponentType } from 'react';

export const CAP_ICON: Record<string, ComponentType<IconProps>> = {
  workspace: WorkspaceIcon,
  library: HdlLibraryIcon,
  rules: RulesIcon,
  runs: RunsIcon,
  reports: ReportsIcon,
  pods: PodsIcon,
  audit: AuditIcon,
  ai: AiIcon,
};
