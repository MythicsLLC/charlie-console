import { EmptyNote, Panel } from '@charlie/ui';

import { errorText } from './format';

/** The shape a page is about to be, held for it while its data arrives: a
 *  header, its actions, and the rows underneath. Every page in the console is
 *  that shape, so one skeleton serves them all, and the layout does not jump
 *  when the real thing lands. */
function PageSkeleton() {
  return (
    <div className="sk" role="status" aria-live="polite">
      <span className="visually-hidden">Loading…</span>
      <div className="sk-toolbar" aria-hidden="true">
        <span className="sk-block sk-title" />
        <span className="sk-block sk-pill sk-push" />
        <span className="sk-block sk-pill sk-pill-sm" />
      </div>
      <Panel>
        <div className="sk-rows panel-pad" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <span key={row} className="sk-block" />
          ))}
        </div>
      </Panel>
    </div>
  );
}

/** What a page shows while its data loads, or when it couldn't. */
export function PageState({ error }: { error?: unknown }) {
  if (!error) return <PageSkeleton />;
  return (
    <Panel>
      <EmptyNote>
        Could not load this page.
        <br />
        <span className="mono">{errorText(error)}</span>
      </EmptyNote>
    </Panel>
  );
}
