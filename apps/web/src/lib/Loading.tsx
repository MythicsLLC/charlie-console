import { EmptyNote, Panel } from '@charlie/ui';

import { errorText } from './format';

/** What a page shows while its data loads, or when it couldn't. */
export function PageState({ error }: { error?: unknown }) {
  if (!error) return <div className="loading">Loading…</div>;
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
