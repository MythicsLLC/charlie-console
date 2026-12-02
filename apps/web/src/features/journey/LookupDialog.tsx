/* The popup behind an attribute's Lookup cell.
 *
 * The lookup's values come from the workspace's pod, not from the catalog, so
 * they are searched and paged on the server: one lookup in a real instance
 * holds 40 629 values and the list cannot be sent, let alone rendered. */

import { Button, EmptyNote, Loading, Modal, TableWrap } from '@charlie/ui';
import { useEffect, useState } from 'react';

import { LOOKUP_PAGE_SIZE, useLookupValues, type Attribute } from '../../api/journey';
import { plural, relTime } from '../../lib/format';

/* Long enough that typing a country does not ask for every prefix of it. */
const TYPING_PAUSE = 250;

function Freshness({ podName, loadedAt }: { podName: string; loadedAt: string | null }) {
  if (!loadedAt) return null;
  return (
    <p className="pick-intro dim">
      From <b>{podName}</b>, loaded {relTime(loadedAt)}.
    </p>
  );
}

export function LookupDialog({
  workspaceId,
  componentId,
  attr,
  onClose,
}: {
  workspaceId: number;
  componentId: number;
  attr: Attribute;
  onClose: () => void;
}) {
  /* "" means every lookup the attribute is bound to; a few have two. */
  const [codeName, setCodeName] = useState('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(typed.trim());
      setPage(1);
    }, TYPING_PAUSE);
    return () => clearTimeout(timer);
  }, [typed]);

  const found = useLookupValues(workspaceId, componentId, attr.id, codeName, q, page);
  const data = found.data;
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / LOOKUP_PAGE_SIZE));
  const start = (page - 1) * LOOKUP_PAGE_SIZE;

  /* Whether anything is being searched for. `typed` and not just `q`, so the
   * popup does not change its mind during the pause before the request. */
  const searching = q !== '' || typed !== '';
  /* Two different things, said differently: the pod has never run the report,
   * or it ran and this lookup has no values. Only the first is the analyst's
   * to fix.
   *
   * Never said while a search is on, whatever the answer carries. "The pod has
   * not loaded the lookup report" is a claim about the lookup, and a search
   * that found nothing is not evidence for it: the rows this search did not
   * match are proof the report ran. A server that reads freshness from the
   * searched rows - which is what this one did until `pod_attributes.values`
   * was fixed, and what an instance still running the old build does - nulls
   * it on every miss, and the popup answered a typo by telling the analyst to
   * go and run a report that had already run. The empty note below says what
   * is actually true: nothing matches what was typed. */
  const neverLoaded = !!data && data.loadedAt === null && !searching;
  const empty = !!data && total === 0;
  /* The box stays while there is a search to undo: before, the never-loaded
   * state drew no box at all, so a word that matched nothing took away the
   * box it was typed into and the popup had to be closed to get it back. */
  const searchable = !neverLoaded || searching;
  /* The first answer only. Afterwards the previous page stays on screen
   * (`keepPreviousData`), so a keystroke dims the rows instead of clearing
   * them. */
  const firstLoad = found.isLoading;
  const working = found.isFetching && !firstLoad;

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Lookup values for ${attr.name}`}
      foot={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {attr.lookups.length > 1 && (
        <div className="page-size" style={{ marginBottom: 8 }}>
          Lookup
          <button
            type="button"
            className={`page-size-opt${codeName === '' ? ' active' : ''}`}
            aria-pressed={codeName === ''}
            onClick={() => {
              setCodeName('');
              setPage(1);
            }}
          >
            All
          </button>
          {attr.lookups.map((name) => (
            <button
              type="button"
              key={name}
              className={`page-size-opt${codeName === name ? ' active' : ''}`}
              aria-pressed={codeName === name}
              onClick={() => {
                setCodeName(name);
                setPage(1);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      {searchable && (
        <div className="src-key-row" style={{ marginBottom: 8 }}>
          <input
            aria-label={`Search the values of ${attr.name}`}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Search a code, a lookup or what it means…"
          />
          {typed !== '' && (
            <Button size="sm" onClick={() => setTyped('')} title="Clear the search">
              Clear
            </Button>
          )}
        </div>
      )}

      <p className="pick-intro dim" aria-live="polite">
        {working ? 'Searching…' : ' '}
      </p>

      {firstLoad && <Loading>Loading values…</Loading>}

      {found.isError ? (
        <EmptyNote>Those values could not be read just now. Close the popup and open it again.</EmptyNote>
      ) : neverLoaded ? (
        <EmptyNote>
          This workspace&apos;s pod has not loaded the lookup report yet. Run it from the pod&apos;s reference data, and
          the values this attribute accepts will show here.
        </EmptyNote>
      ) : empty ? (
        <EmptyNote>
          {q ? `No value matches “${q}”.` : 'The report ran, but this lookup came back with no values.'}
        </EmptyNote>
      ) : (
        data && (
          <div style={{ opacity: working ? 0.55 : 1, transition: 'opacity 120ms ease' }}>
            <TableWrap label={`Values of ${attr.name}`}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Code_Name</th>
                    <th>Value</th>
                    <th>Meaning</th>
                    <th>Enabled_Flag</th>
                    <th>Effective_Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.values.map((row) => (
                    <tr key={`${row.codeName}/${row.value}`}>
                      <td className="mono dim">{row.codeName}</td>
                      <td className="mono">
                        <b>{row.value}</b>
                      </td>
                      <td>{row.meaning}</td>
                      <td className="dim">{row.enabledFlag}</td>
                      <td className="dim">{row.effectiveDate || '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <div className="table-foot">
              <div className="dim">
                {start + 1}–{Math.min(start + LOOKUP_PAGE_SIZE, total)} of {plural(total, 'value')}
              </div>
              {pages > 1 && (
                <div className="dim">
                  <button
                    type="button"
                    className="page-size-opt"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                    aria-label="Previous page"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="page-size-opt"
                    disabled={page >= pages}
                    onClick={() => setPage(page + 1)}
                    aria-label="Next page"
                  >
                    ›
                  </button>
                </div>
              )}
            </div>
            <Freshness podName={data.podName} loadedAt={data.loadedAt} />
          </div>
        )
      )}
    </Modal>
  );
}
