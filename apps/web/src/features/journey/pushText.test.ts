/* `toolLine` decides whether the push's steps can be drawn by a component
 * that knows three states. Everything here is about the line it refuses. */

import { describe, expect, it } from 'vitest';

import type { Upload, UploadStep } from '../../api/uploads';
import { allStepsDone, stepTime, toolLine, worthWatching } from './pushText';

const FINISHED = '2026-11-17T13:48:22.000Z';

const step = (over: Partial<UploadStep> = {}): UploadStep => ({
  key: 'import',
  label: 'Import',
  state: 'waiting',
  finishedAt: null,
  detail: '',
  ...over,
});

const line = (...states: UploadStep['state'][]): UploadStep[] =>
  states.map((state, at) => step({ label: `Step ${at + 1}`, state }));

describe('the push steps as a tool-call list', () => {
  it('puts the spinner past the end when every step is done', () => {
    const made = toolLine(line('done', 'done', 'done'));
    expect(made?.active).toBe(3);
    expect(made?.steps.map((s) => s.label)).toEqual(['Step 1', 'Step 2', 'Step 3']);
  });

  it('puts it on the step in hand', () => {
    expect(toolLine(line('done', 'running', 'waiting'))?.active).toBe(1);
  });

  it('draws a push that has only just started', () => {
    expect(toolLine(line('running', 'waiting', 'waiting'))?.active).toBe(0);
  });

  it('refuses a push that failed, which it has no mark for', () => {
    expect(toolLine(line('done', 'failed', 'waiting'))).toBeNull();
  });

  it('refuses a push with a skipped step, for the same reason', () => {
    expect(toolLine(line('done', 'skipped', 'done'))).toBeNull();
  });

  it('refuses a push where nothing has started yet', () => {
    // Every step waiting would put a spinner on the first of them, which
    // would say Oracle is working on something it has not been sent.
    expect(toolLine(line('waiting', 'waiting'))).toBeNull();
  });

  it('refuses a line that is not a line', () => {
    expect(toolLine(line('done', 'running', 'done'))).toBeNull();
    expect(toolLine(line('running', 'running'))).toBeNull();
  });

  it('refuses a push with no steps at all', () => {
    expect(toolLine([])).toBeNull();
  });

  it('says whose machine the step ran on, what it did, and when it landed', () => {
    const made = toolLine([step({ key: 'import', state: 'done', detail: '3 of 3 imported', finishedAt: FINISHED })]);
    expect(made?.steps[0]?.detail).toBe(`Instance · 3 of 3 imported · ${stepTime(FINISHED)}`);
  });

  it('names Mythics for the one step that does not happen in the pod', () => {
    const made = toolLine([step({ key: 'build', label: 'Build the .dat file', state: 'running' })]);
    expect(made?.steps[0]?.detail).toBe('Mythics');
  });

  it('leaves the detail empty rather than drawing an empty line', () => {
    const made = toolLine([step({ key: 'load', state: 'running', detail: '' })]);
    // 'Instance' is all there is to say, so that is all it says - but a
    // component that hides an empty detail needs it to be properly empty.
    expect(made?.steps[0]?.detail).toBe('Instance');
    expect(toolLine([step({ key: 'load', state: 'done', detail: '', finishedAt: null })])?.steps[0]?.detail).toBe(
      'Instance',
    );
  });

  it('has no clock for a step that has not finished', () => {
    expect(stepTime(null)).toBe('');
  });
});

/* What the workspace reads to decide the push has nothing left to do, and
 * its kept files can be offered as the whole account of it. */
describe('a push with every step through', () => {
  it('is the one where nothing is left to happen', () => {
    expect(allStepsDone(line('done', 'done', 'done'))).toBe(true);
  });

  it('is not one still working', () => {
    expect(allStepsDone(line('done', 'running', 'waiting'))).toBe(false);
  });

  it('is not one that failed or skipped a step', () => {
    expect(allStepsDone(line('done', 'failed'))).toBe(false);
    expect(allStepsDone(line('done', 'skipped'))).toBe(false);
  });

  it('is not a push with no steps at all', () => {
    expect(allStepsDone([])).toBe(false);
  });
});

/* Whether the meters and the step list are still worth their room under the
 * file the workspace is preparing to send. */
describe('a push worth watching', () => {
  const at = (status: Upload['status']): Upload => ({ status }) as Upload;

  it('is one that is still moving', () => {
    expect(worthWatching(at('Queued'))).toBe(true);
    expect(worthWatching(at('In progress'))).toBe(true);
  });

  it('is one that went wrong, which nobody has read yet', () => {
    expect(worthWatching(at('Failed'))).toBe(true);
    expect(worthWatching(at('Cancelled'))).toBe(true);
    expect(worthWatching(at('Completed with errors'))).toBe(true);
  });

  it('is not one that landed cleanly, which has said all it has to say', () => {
    expect(worthWatching(at('Succeeded'))).toBe(false);
  });
});
