/* Step 4's four sub-steps: take the template, say what each legacy value
 * becomes, transform, take the result away.
 *
 * Drawn as the workspace's own stepper (`jr-stepper`), one train inside
 * another, so the two read the same way: a dot per step, a tick when it is
 * done, a line between, and the selected one's panel underneath.
 *
 * Sub-steps 1 and 2 are optional. A component whose values need no mapping
 * goes straight to 3, which is what the step did before this existed. */

import { cx } from '@charlie/ui';
import { Fragment, type ReactNode } from 'react';

export interface SubStepDef {
  id: string;
  label: string;
  title: string;
  intro: ReactNode;
  done?: boolean;
  optional?: boolean;
  action: ReactNode;
  note?: ReactNode;
}

export function SubStepper({
  steps,
  at,
  onPick,
  label,
}: {
  steps: SubStepDef[];
  at: number;
  onPick: (index: number) => void;
  label: string;
}) {
  const current = steps[at] ?? steps[0];
  return (
    <div className="sub-stepper">
      <nav className="jr-stepper jr-sub" aria-label={label}>
        {steps.map((step, i) => (
          <Fragment key={step.id}>
            {i > 0 && <span className={cx('jr-line', steps[i - 1]?.done && 'done')} aria-hidden="true" />}
            <button
              type="button"
              className={cx(
                'jr-step',
                step.done ? 'is-done' : step.optional ? 'is-optional' : 'is-todo',
                i === at && 'is-current',
              )}
              aria-current={i === at ? 'step' : undefined}
              title={`${step.title}${step.optional ? ' — optional' : ''}`}
              onClick={() => onPick(i)}
            >
              <span className="jr-dot">{step.done ? '✓' : i + 1}</span>
              <span className="jr-label">{step.label}</span>
            </button>
          </Fragment>
        ))}
      </nav>
      {current && (
        <div className="sub-panel">
          <div className="sub-panel-body">
            <b>{current.title}</b>
            {current.optional && <span className="dim"> · optional</span>}
            <div className="dim">{current.intro}</div>
            {current.note && <div className="sub-step-note">{current.note}</div>}
          </div>
          <div className="sub-panel-action">{current.action}</div>
        </div>
      )}
    </div>
  );
}
