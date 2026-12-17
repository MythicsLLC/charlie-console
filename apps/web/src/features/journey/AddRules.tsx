/* Attaching library rules to a workspace: the other end of the Rule Library.
 *
 * The same pool and the same problem of finding one in it, from the other
 * side. A consultant setting a workspace up is not looking for *a* rule -
 * they are working down a structure, component by component, asking "what
 * does the library already have for this one" each time. The dialog used to
 * answer that for exactly the component whose step it was opened from, so
 * the answer to the next one meant closing it, finding the component in the
 * tree, opening its journey, walking to step 6, and pressing the button
 * again. Five actions to ask the same question about the component below.
 *
 * So the three pickers are here, and they are not filters. They move the
 * dialog: module, then business object within it, then component within
 * that - the workspace's own structure, not the catalog's, because a rule
 * cannot be attached to a component this workspace does not carry. Picking
 * a component is retargeting, and the pool, the count and the button all
 * follow it.
 *
 * Under them is the finder, which does narrow: the search - the one that
 * matters when the pool is in the hundreds and the name is half remembered -
 * and the level, which is how a generic rule is found. A check written for
 * every component of Worker, or for every component there is, is offered
 * here beside the ones written for this component alone, and until the level
 * was askable the two were indistinguishable in a flat list of names.
 */

import { Button, Checkbox, EmptyNote, Loading, Modal, Tag } from '@charlie/ui';
import { useState } from 'react';

import { useCatalog, useWorkspaces, type Component, type Rule } from '../../api/core';
import { useAvailableRules, useJourneyActions } from '../../api/journey';
import { plural } from '../../lib/format';
import { quietly, useRun } from '../../lib/useRun';
import { filterRules, NO_FILTERS, type RuleFilters } from '../rules/library';
import { RuleFinder } from '../rules/RuleFinder';
import { workspaceTree, type TreeModule } from './model';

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

/** Where the dialog is standing, as the three pickers read it. */
interface Target {
  module: string;
  object: string;
  component: Component;
}

/** Where a component sits in the workspace's structure. The pickers are
 *  filled from the tree and not from the catalog: a rule cannot be attached
 *  to a component this workspace does not carry, so offering one would be
 *  offering a dead end. */
function place(tree: TreeModule[], component: Component): Target | null {
  for (const m of tree) {
    for (const b of m.bos) {
      if (b.components.some((c) => c.id === component.id)) {
        return { module: m.module.name, object: b.bo.name, component };
      }
    }
  }
  return null;
}

/** The first component under a module, or under one of its business objects:
 *  where the pickers land when the one above them moves. Choosing "Core HR"
 *  has to mean some component of Core HR, because the rules below are a
 *  question about one component and there is no such thing as half an
 *  answer. */
function firstUnder(tree: TreeModule[], module: string, object?: string): Target | null {
  const m = tree.find((x) => x.module.name === module);
  if (!m) return null;
  const b = object ? m.bos.find((x) => x.bo.name === object) : m.bos[0];
  const component = b?.components[0];
  if (!b || !component) return null;
  return { module: m.module.name, object: b.bo.name, component };
}

/** One of the pickers that moves the dialog. The same control the finder's
 *  pickers are, because they sit on the same line and reading one row as two
 *  kinds of thing is the reading this has to earn - the label says which
 *  kind each is, and the heading over the row says the row retargets. */
function Pick({
  id,
  label,
  value,
  options,
  onPick,
}: {
  id: string;
  label: string;
  value: string;
  options: string[];
  onPick: (value: string) => void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      className="rule-narrow is-set"
      value={value}
      onChange={(e) => onPick(e.target.value)}
    >
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

export function AddRules({
  workspaceId,
  component,
  rules,
  onClose,
}: {
  workspaceId: number;
  /** The component whose step this was opened from: where the pickers
   *  start, and nothing more - they move from there. */
  component: Component;
  /** The library, for looking the available ids up in. */
  rules: Rule[];
  onClose: () => void;
}) {
  const workspaces = useWorkspaces();
  const catalog = useCatalog();
  const workspace = workspaces.data?.find((w) => w.id === workspaceId);
  const tree = workspace && catalog.data ? workspaceTree(catalog.data, workspace.componentIds) : [];

  /* Where the dialog is standing. Held here rather than read from the page,
     because moving it is the whole point: the page behind stays where it
     was, and somebody who came to attach six rules across four components
     does not lose the journey they were on. */
  const [at, setAt] = useState<Target | null>(null);
  const here = at ?? place(tree, component) ?? { module: '', object: '', component };
  const target = here.component;

  const available = useAvailableRules(workspaceId, target.id, true);
  const actions = useJourneyActions(workspaceId);
  const run = useRun();
  const [chosen, setChosen] = useState<number[]>([]);
  const [filters, setFilters] = useState<RuleFilters>(NO_FILTERS);

  /** Moving the dialog. The ticks go with it: they were about the component
   *  that was standing here, the rules below are a different set entirely,
   *  and a button offering to add six rules to a component none of them were
   *  ticked against would be a button that lied. */
  const moveTo = (next: Target | null) => {
    if (!next || next.component.id === target.id) return;
    setAt(next);
    setChosen([]);
  };

  const modules = tree.map((m) => m.module.name);
  const objects = tree.find((m) => m.module.name === here.module)?.bos.map((b) => b.bo.name) ?? [];
  const components =
    tree.find((m) => m.module.name === here.module)?.bos.find((b) => b.bo.name === here.object)?.components ?? [];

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
                  /* Not closed. Somebody attaching rules is working down a
                     structure, and the next component is one picker away:
                     closing on each save is what made this five actions per
                     component. The ticks go, because they have been
                     spent. */
                ).then(() => setChosen([])),
              )
            }
          >
            {chosen.length ? `Add ${plural(chosen.length, 'rule')} to ${target.name}` : 'Add rules'}
          </Button>
        </>
      }
    >
      {/* Where to add them. Three pickers down the workspace's own
          structure, which is what lets one dialog answer "what has the
          library got for this one" for every component in it. */}
      <div className="rule-finder rule-finder-inset pick-target">
        <span className="pick-target-label" id="add_rule_where">
          Add to
        </span>
        {tree.length > 0 && (
          <>
            <Pick
              id="add_rule_module"
              label="Module"
              value={here.module}
              options={modules}
              onPick={(v) => moveTo(firstUnder(tree, v))}
            />
            <Pick
              id="add_rule_object"
              label="Business object"
              value={here.object}
              options={objects}
              onPick={(v) => moveTo(firstUnder(tree, here.module, v))}
            />
            <select
              id="add_rule_component"
              aria-label="Component"
              className="rule-narrow is-set"
              value={String(target.id)}
              onChange={(e) => {
                const found = components.find((c) => String(c.id) === e.target.value);
                if (found) moveTo({ ...here, component: found });
              }}
            >
              {components.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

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
          /* Not the three that walk the catalog: those are above, and they
             move the dialog rather than narrow it. What is left is what
             still tells these rules apart - how wide each is written, what
             it does to the load, who wrote it - and the search. */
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
