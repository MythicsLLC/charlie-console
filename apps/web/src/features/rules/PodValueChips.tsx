/* The pod's own codes, as chips a rule's author puts in their SQL.
 *
 * A rule comparing `action_code = 'HIRE'` is naming a value the customer's
 * instance defines, and one instance's actions are not the next one's: typed
 * from memory, a rule goes out looking for TERMINATION where the pod says
 * TERM, matches nothing, and passes every record it was written to catch.
 *
 * These are the values the pod actually returned - the lookups its report
 * already loaded - so the code in the query is a code that exists. Clicking
 * one puts it in quoted, where the caret is, because that is how the SQL
 * beside it reads a value.
 */

import { Button, cx, Loading } from '@charlie/ui';
import { useState } from 'react';

import { usePods } from '../../api/core';
import { usePodValues } from '../../api/runs';
import { plural } from '../../lib/format';

/* The panel itself. Its button is in the SQL box's toolbar, beside Format
 * and Show tables, and the panel opens underneath the box - inside the
 * toolbar it was a flex item, squeezing the buttons into a strip. */
export function PodValueChips({
  open,
  onClose,
  onInsert,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  const pods = usePods();
  const [podId, setPodId] = useState<number | null>(null);
  const [picked, setPicked] = useState('');
  const [q, setQ] = useState('');
  // The first pod is as good a default as any: an author picking codes is
  // picking a customer's instance, and most consoles have one in front.
  const pod = podId ?? pods.data?.[0]?.id ?? null;
  const found = usePodValues(open ? pod : null, picked, q);
  const lookups = found.data?.lookups ?? [];
  const values = found.data?.values ?? [];
  /* Open it and the chips are there: asked for no lookup in particular, the
   * pod answers with the first one it holds and says which that was. Naming
   * one first is a question nobody opening this can answer - the instance's
   * own names are what they came here to read - and the rest are a dropdown
   * away. */
  const lookup = picked || found.data?.lookup || '';

  if (!open) return null;

  return (
    <section className="pod-values" aria-label="Values from a pod">
      <div className="pod-values-head">
        <label htmlFor="pv_pod">Values from</label>
        <select id="pv_pod" value={pod ?? ''} onChange={(e) => setPodId(Number(e.target.value) || null)}>
          {(pods.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.env}
            </option>
          ))}
        </select>
        <select
          aria-label="Lookup"
          value={lookup}
          onChange={(e) => {
            setPicked(e.target.value);
            setQ('');
          }}
        >
          <option value="">Choose a lookup…</option>
          {lookups.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        {(lookup || lookups.length > 0) && (
          <input
            type="search"
            aria-label="Search codes"
            placeholder="Search codes…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        )}
        <Button size="sm" className="push-right" onClick={onClose}>
          Hide
        </Button>
      </div>

      {found.isPending ? (
        <Loading>Reading what the pod returned…</Loading>
      ) : !lookups.length ? (
        <p className="field-hint">
          This pod has no lookup values loaded. They arrive with its lookup report, on the Report Library page.
        </p>
      ) : values.length ? (
        <>
          <ul className="pod-values-chips">
            {values.map((v) => (
              <li key={v.value}>
                <button
                  type="button"
                  className={cx('tag', 'tag-btn', 'mono', !v.enabled && 'is-off')}
                  title={`${v.meaning || v.value}${v.enabled ? '' : ' — not enabled in this pod'}`}
                  // Quoted, which is how the SQL beside it reads a value.
                  onClick={() => onInsert(`'${v.value.replace(/'/g, "''")}'`)}
                >
                  {v.value}
                </button>
              </li>
            ))}
          </ul>
          <p className="field-hint">
            {plural(values.length, 'code')} from <span className="mono">{lookup}</span>. Clicking one puts it in the
            SQL, quoted, where the caret is.
          </p>
        </>
      ) : (
        <p className="field-hint">Nothing in {lookup} matches that.</p>
      )}
    </section>
  );
}
