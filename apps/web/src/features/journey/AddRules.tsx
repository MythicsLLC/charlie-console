/* Attaching library rules to a workspace: the other end of the Rule Library.
 *
 * The same pool and the same problem of finding one in it, from the other
 * side. The dialog answers one question - what has the library already got
 * for this component - about the component whose step it was opened from,
 * and nothing else.
 *
 * So what is in it is the finder: the search - the one that matters when the
 * pool is in the hundreds and the name is half remembered - and the level,
 * which is how a generic rule is found. A check written for every component
 * of Worker, or for every component there is, is offered here beside the
 * ones written for this component alone, and until the level was askable the
 * two were indistinguishable in a flat list of names.
 */

import { Button, Checkbox, EmptyNote, Loading, Modal, Tag } from '@charlie/ui';
import { useState } from 'react';

import { type Component, type Rule } from '../../api/core';
import { useAvailableRules, useJourneyActions } from '../../api/journey';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { filterRules, NO_FILTERS, type RuleFilters } from '../rules/library';
import { RuleFinder } from '../rules/RuleFinder';

/** What a rule does to the load, beside its name. The severity says it: an
 *  error leaves the records it flags out of the .dat, a warning loads them.
 *  Only the pairing that is not what the severity means is worth a tag. */
export function RuleEffect({ rule }: { rule: Rule }) {
  return (
    <>
      {rule.severity === 'warning' && <Tag>warning</Tag>}
      {rule.severity === 'warning' && !rule.includeInDat && <Tag>not in .dat</Tag>}
      {rule.severity === 'error' && rule.includeInDat && <Tag>loads anyway</Tag>}
    </>
  );
}

/** How wide a rule is written, as a word on the row. Nothing on a rule
 *  written for this component: that is the ordinary case and a tag on every
 *  row is a tag nobody reads. The three wider ones are the generic checks,
 *  and which they are is the thing worth saying. */
function RuleLevel({ rule }: { rule: Rule }) {
  if (rule.scope === 'common') return <Tag>built in</Tag>;
  if (rule.scope === 'global') return <Tag>generic</Tag>;
  if (rule.scope === 'module') return <Tag>generic · module</Tag>;
  if (rule.scope === 'business_object') return <Tag>generic · business object</Tag>;
  return null;
}

export function AddRules({
  workspaceId,
  component,
  rules,
  onClose,
}: {
  workspaceId: number;
  /** The component whose step this was opened from: the one the rules are
   *  being attached to. */
  component: Component;
  /** The library, for looking the available ids up in. */
  rules: Rule[];
  onClose: () => void;
}) {
  const target = component;

  const available = useAvailableRules(workspaceId, target.id, true);
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [chosen, setChosen] = useState<number[]>([]);
  const [filters, setFilters] = useState<RuleFilters>(NO_FILTERS);

  const all = (available.data ?? []).map((id) => rules.find((r) => r.id === id)).filter(Boolean) as Rule[];
  const list = filterRules(all, [], filters);
  // Ticked rules that the filters have since hidden are still going to be
  // added: narrowing the list is not unticking, and the button counts what
  // will really happen.
  const hidden = chosen.filter((id) => !list.some((r) => r.id === id)).length;

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Add rules"
      size="large"
      foot={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!chosen.length || actions.attachRules.isPending}
            onClick={() =>
              quietly(
                run(
                  () => actions.attachRules.mutateAsync({ componentId: target.id, ruleIds: chosen }),
                  `Added ${plural(chosen.length, 'rule')} to ${target.name}`,
                ).then(onClose),
              )
            }
          >
            {chosen.length ? `Add ${plural(chosen.length, 'rule')} to ${target.name}` : 'Add rules'}
          </Button>
        </>
      }
    >
      <p className="pick-intro">
        Approved library rules that fit {target.name} and aren&apos;t attached yet — the ones written for it, and the
        generic ones written for everything above it.
      </p>

      {all.length > 0 && (
        <RuleFinder
          rules={all}
          entries={[]}
          filters={filters}
          onFilters={setFilters}
          /* What tells these rules apart - how wide each is written, what it
             does to the load, who wrote it - and the search. */
          fields={['level', 'severity', 'owner']}
          className="rule-finder-inset"
          idPrefix="add_rule"
          placeholder={`Search the ${plural(all.length, 'rule')} that fit ${target.name}…`}
        >
          <span className="rule-finder-count">
            {list.length === all.length ? plural(all.length, 'rule') : `${list.length} of ${all.length}`}
            {hidden > 0 && ` · ${hidden} ticked out of sight`}
          </span>
        </RuleFinder>
      )}
      {available.isPending ? (
        <Loading />
      ) : list.length ? (
        <div className="row-list picker-list">
          {list.map((rule) => (
            <label className="row-item" key={rule.id}>
              <div className="row-main">
                <Checkbox
                  checked={chosen.includes(rule.id)}
                  onChange={() =>
                    setChosen(chosen.includes(rule.id) ? chosen.filter((id) => id !== rule.id) : [...chosen, rule.id])
                  }
                />
                <div>
                  <div className="row-title">
                    {rule.name} <RuleLevel rule={rule} />
                    <RuleEffect rule={rule} />
                  </div>
                  <div className="row-meta">{rule.description || 'No description'}</div>
                </div>
              </div>
            </label>
          ))}
        </div>
      ) : all.length ? (
        <EmptyNote action={<Button onClick={() => setFilters(NO_FILTERS)}>Clear search and filters</Button>}>
          No rule here matches that.
        </EmptyNote>
      ) : (
        <EmptyNote>Every approved rule that fits {target.name} is already attached.</EmptyNote>
      )}
    </Modal>
  );
}
