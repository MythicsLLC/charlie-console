/* One component's journey (§B4 "Component page"): compact header with the
 * stepper, then the step panel with its status and a Back / Next footer.
 * Which step is shown is the page's (in the URL); whether a step is done is
 * always derived by status.ts. */

import { Button, cx, Pill, type Tone } from '@charlie/ui';
import { Fragment, type ComponentType } from 'react';

import type { BusinessObject, Component, Module } from '../../api/core';
import { widthPct } from '../../lib/css';
import {
  AttributesStep,
  CustomerDataStep,
  KeysStep,
  OracleStep,
  ReportMapStep,
  ReviewStep,
  RulesStep,
  TransformStep,
  ValidateStep,
  type StepProps,
} from './Steps';
import {
  firstTodoIndex,
  isFinished,
  progress,
  STEPS,
  stepStatus,
  validateBlockers,
  type Facts,
  type StepId,
} from './status';

const PANELS: Record<StepId, ComponentType<StepProps>> = {
  customerData: CustomerDataStep,
  attributes: AttributesStep,
  keys: KeysStep,
  transform: TransformStep,
  oracle: OracleStep,
  reportMap: ReportMapStep,
  rules: RulesStep,
  validate: ValidateStep,
  review: ReviewStep,
};

const PILL: Record<string, [Tone, string]> = {
  done: ['success', 'Done'],
  todo: ['accent', 'To do'],
  optional: ['neutral', 'Optional'],
  skipped: ['neutral', 'Skipped'],
};

export function Journey({
  module,
  bo,
  component,
  facts,
  step,
  onStep,
  onGoToUpload,
  panelProps,
}: {
  module: Module;
  bo: BusinessObject;
  component: Component;
  facts: Facts;
  step: number;
  onStep: (step: number) => void;
  /** The end of the journey: the business object's screen, at its cloud
   *  upload. One component is never pushed on its own - the .dat carries
   *  the whole business object - so the last step hands over to it. */
  onGoToUpload: () => void;
  panelProps: Omit<StepProps, 'goStep' | 'blockers' | 'bo' | 'component'>;
}) {
  const index = Math.min(Math.max(step, 1), STEPS.length) - 1;
  const current = STEPS[index]!;
  const status = stepStatus(current.id, facts);
  const next = firstTodoIndex(facts);
  const { done, total } = progress(facts);
  const [tone, label] = PILL[status.state]!;
  const Panel = PANELS[current.id];
  const isLast = index === STEPS.length - 1;

  return (
    <>
      <div className="panel jr-top">
        <div className="jr-title">
          <h1>{component.name}</h1>
          <p>
            {module.name} › {bo.name}
          </p>
        </div>
        <nav className="jr-stepper" aria-label={`${component.name} steps`}>
          {STEPS.map((s, i) => {
            const n = i + 1;
            const { state } = stepStatus(s.id, facts);
            const prev = i ? stepStatus(STEPS[i - 1]!.id, facts).state : null;
            return (
              <Fragment key={s.id}>
                {i > 0 && <span className={cx('jr-line', prev && isFinished(prev) && 'done')} aria-hidden="true" />}
                <button
                  type="button"
                  className={cx('jr-step', `is-${state}`, n === index + 1 && 'is-current', i === next && 'is-next')}
                  aria-current={n === index + 1 ? 'step' : undefined}
                  title={`${s.label} — ${PILL[state]![1]}`}
                  onClick={() => onStep(n)}
                >
                  <span className="jr-dot">{state === 'done' ? '✓' : state === 'skipped' ? '–' : n}</span>
                  <span className="jr-label">{s.short}</span>
                </button>
              </Fragment>
            );
          })}
        </nav>
        <div className="jr-compact">
          <span>
            Step {index + 1} of {STEPS.length} · <b>{current.label}</b>
          </span>
          <span className="jr-bar" title={`${done} of ${total} steps done`}>
            <i style={widthPct(done, total)} />
          </span>
        </div>
      </div>

      <div className="panel jr-panel">
        <div className="jr-body">
          <div className="jr-head">
            <div>
              <h2>{current.title}</h2>
              <p>{current.why}</p>
            </div>
            <div className="jr-status">
              <Pill tone={tone} dot={status.state !== 'optional'}>
                {label}
              </Pill>
              <span className="dim">{status.note}</span>
            </div>
          </div>
          {/* Keyed by the component, so changing which component is open
              starts its panel fresh. The step panels hold a good deal of
              state about the component in front of them - which page of the
              attributes, which rules are ticked to be added, which dialog is
              open, what the last sync changed - and React keeps a component
              of the same type mounted across a prop change. So picking
              another component in the tree carried all of it across: an open
              "Add rules" dialog stayed open over the new component, still
              holding the rules ticked for the old one. */}
          <Panel
            key={component.id}
            {...panelProps}
            bo={bo}
            component={component}
            goStep={onStep}
            blockers={validateBlockers(facts)}
          />
        </div>
        <div className="jr-foot">
          {index > 0 ? <Button onClick={() => onStep(index)}>← Back</Button> : <span />}
          {isLast ? (
            <Button variant="primary" onClick={onGoToUpload}>
              Open Upload to Cloud
            </Button>
          ) : (
            <Button variant={isFinished(status.state) ? 'primary' : 'default'} onClick={() => onStep(index + 2)}>
              Next: {STEPS[index + 1]!.label} →
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
