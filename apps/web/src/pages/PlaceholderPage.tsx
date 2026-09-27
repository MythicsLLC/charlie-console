/* Stands in for a page until its roadmap phase builds it. Uses the real
 * header and intro, so the shell and copy can be reviewed against the mockup. */

import { EmptyNote, PageHeader, Panel } from '@charlie/ui';

import type { Me } from '../api/auth';
import type { PageDef } from '../app/pages';

export function PlaceholderPage({ page, me }: { page: PageDef; me: Me }) {
  return (
    <div className="page">
      <PageHeader title={page.label(me.role)} intro={page.intro(me.role)} />
      <Panel>
        <EmptyNote>This page is built in Phase {page.phase} of the roadmap.</EmptyNote>
      </Panel>
    </div>
  );
}
