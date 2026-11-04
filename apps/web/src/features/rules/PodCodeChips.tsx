/* The codes a rule will actually meet, as chips its author puts in the SQL.
 *
 * A rule comparing `"ActionCode" = 'HIRE'` is naming a value the customer's
 * instance defines, and one instance's codes are not the next one's — nor are
 * an employee's the same as a contingent worker's. Typed from memory, a rule
 * goes out looking for TERMINATION where the pod says TERM, matches nothing,
 * and passes every record it was written to catch.
 *
 * So the chips are the pod's miscellaneous setup, as somebody filled it in:
 * the assignment types it names, and under each the hire, rehire, termination
 * and global-transfer codes put against them. Nothing else is here — what a
 * lookup holds is every code the instance ever defined and says nothing about
 * which of them this customer loads, and that is what Pod values is for. The
 * pod is the one behind the workspace the author is testing against, so there
 * is nothing to choose here and nothing to get wrong. Clicking a chip puts
 * the code in quoted, which is how the SQL beside it reads a value.
 */

import { Button, Loading } from '@charlie/ui';

import { ACTION_GROUPS, type ActionGroup } from '../../api/core';
import { usePodCodes } from '../../api/runs';

/* The panel itself. The button that opens it is in the SQL box's toolbar,
 * beside Format and Show tables, because that is where an author looks for
 * what acts on the query - and the panel opens underneath the box, where it
 * has the width to show a row per event. */
export function PodCodeChips({
  workspaceId,
  open,
  onClose,
  onInsert,
}: {
  workspaceId: number | null;
  open: boolean;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  const found = usePodCodes(open ? workspaceId : null);
  if (!open) return null;

  const codes = found.data;
  return (
    <section className="pod-codes" aria-label="Codes from the pod">
      <div className="pod-codes-head">
        <span className="pod-codes-title">
          Codes from {codes?.podName || 'the pod'}
          {codes?.podName && <span className="dim"> · the instance this runs against</span>}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Hide
        </Button>
      </div>
      {workspaceId === null ? (
        <p className="field-hint">
          Choose a workspace under <b>Test SQL</b> and these are its pod&apos;s own codes — the words the rule will
          meet, rather than remembered ones.
        </p>
      ) : found.isPending ? (
        <Loading />
      ) : found.error ? (
        <p className="field-hint is-warn">The pod&apos;s codes could not be read.</p>
      ) : (
        <>
          {codes?.note && <p className="field-hint">{codes.note}</p>}
          {(codes?.assignmentTypes ?? []).map((type) => (
            <div className="pod-codes-type" key={type.value}>
              <h5>
                {/* The type itself is a value a rule compares against too. */}
                <Chip value={type.value} onInsert={onInsert} />
              </h5>
              {ACTION_GROUPS.map(({ key, label }) => {
                const group = type.groups[key as ActionGroup] ?? [];
                if (!group.length) return null;
                return (
                  <div className="pod-codes-row" key={key}>
                    <span className="pod-codes-event">{label}</span>
                    <ul className="pod-codes-chips">
                      {group.map((code) => (
                        <li key={code}>
                          <Chip value={code} onInsert={onInsert} />
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

/** One code, put into the SQL quoted where the caret is. */
function Chip({ value, onInsert }: { value: string; onInsert: (text: string) => void }) {
  return (
    <button
      type="button"
      className="tag tag-btn mono"
      title={`Put '${value}' in the SQL`}
      onClick={() => onInsert(`'${value}'`)}
    >
      {value}
    </button>
  );
}
