/* A dropdown of checkboxes: one field, several answers.
 *
 * The two things a caller depends on are the ones tested here - the answer
 * comes back in the order the options are offered, and `onClosed` fires once
 * per opening, because that is where a form that saves as a field is left
 * does its saving. */

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';

import { CheckMenu } from './index';

const OPTIONS = [{ value: 'PersonNumber' }, { value: 'LegalEmployer' }, { value: 'ActionCode' }];

/** The caller's half of it: state, as every real one holds it. */
function Field({
  options = OPTIONS,
  initial = [] as string[],
  onClosed,
}: {
  options?: { value: string; note?: string }[];
  initial?: string[];
  onClosed?: () => void;
}) {
  const [chosen, setChosen] = useState(initial);
  return (
    <CheckMenu
      label="Starts again at 1 on"
      options={options}
      chosen={chosen}
      onChange={setChosen}
      onClosed={onClosed}
      placeholder="Nothing chosen"
    />
  );
}

describe('CheckMenu', () => {
  it('says what is chosen, and reads as a placeholder while nothing is', async () => {
    const user = userEvent.setup();
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Starts again at 1 on' });
    expect(trigger).toHaveTextContent('Nothing chosen');
    expect(trigger).toHaveClass('is-empty');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    await user.click(screen.getByRole('checkbox', { name: 'LegalEmployer' }));
    expect(trigger).toHaveTextContent('LegalEmployer');
    expect(trigger).not.toHaveClass('is-empty');
  });

  it('hands back the combination in the order the options are offered', async () => {
    const user = userEvent.setup();
    render(<Field />);
    await user.click(screen.getByRole('button', { name: 'Starts again at 1 on' }));
    // Ticked the other way round: the same combination has to read the same
    // way whichever box was ticked first.
    await user.click(screen.getByRole('checkbox', { name: 'LegalEmployer' }));
    await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
    expect(screen.getByRole('button', { name: 'Starts again at 1 on' })).toHaveTextContent(
      'PersonNumber, LegalEmployer',
    );
  });

  it('counts the rest once there are more names than a field can hold', async () => {
    const user = userEvent.setup();
    render(<Field initial={['PersonNumber', 'LegalEmployer']} />);
    const trigger = screen.getByRole('button', { name: 'Starts again at 1 on' });
    await user.click(trigger);
    await user.click(screen.getByRole('checkbox', { name: 'ActionCode' }));
    expect(trigger).toHaveTextContent('PersonNumber +2');
    // And the whole of it is still readable: on the field as its tooltip,
    // and counted in the panel's own footer.
    expect(trigger).toHaveAttribute('title', 'PersonNumber, LegalEmployer, ActionCode');
    expect(screen.getByText('3 chosen')).toBeInTheDocument();
  });

  it('stays open across a combination and closes once, however it is closed', async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    render(<Field onClosed={onClosed} />);
    const trigger = screen.getByRole('button', { name: 'Starts again at 1 on' });

    await user.click(trigger);
    await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
    await user.click(screen.getByRole('checkbox', { name: 'ActionCode' }));
    expect(onClosed).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('checkbox')).toBeNull();
    // Escape hands the field back, so the next key is typed at it.
    expect(trigger).toHaveFocus();

    // The button again, and a click elsewhere: each one closing, each one
    // closing once.
    await user.click(trigger);
    await user.click(trigger);
    expect(onClosed).toHaveBeenCalledTimes(2);
    await user.click(trigger);
    await user.click(document.body);
    expect(onClosed).toHaveBeenCalledTimes(3);
  });

  it('closes on Escape and lets nothing behind it hear the key', async () => {
    /* The field is usually inside a dialog, and a dialog closes on Escape
       too. One Escape used to close both, so shutting a dropdown took the
       form with it and whatever had not been saved. */
    const user = userEvent.setup();
    const behind = vi.fn();
    render(
      <div onKeyDown={behind}>
        <Field />
      </div>,
    );
    const trigger = screen.getByRole('button', { name: 'Starts again at 1 on' });
    await user.click(trigger);
    await user.click(screen.getByRole('checkbox', { name: 'PersonNumber' }));
    behind.mockClear();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(behind).not.toHaveBeenCalled();

    // Closed, the key is nobody's business but the page's again.
    await user.keyboard('{Escape}');
    expect(behind).toHaveBeenCalled();
  });

  it('clears the lot', async () => {
    const user = userEvent.setup();
    render(<Field initial={['PersonNumber']} />);
    const trigger = screen.getByRole('button', { name: 'Starts again at 1 on' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(trigger).toHaveTextContent('Nothing chosen');
  });

  it('filters once the list is longer than the panel, and says when nothing matches', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, i) => ({ value: `Attribute${i}` }));
    render(<Field options={many} />);
    await user.click(screen.getByRole('button', { name: 'Starts again at 1 on' }));
    const filter = screen.getByLabelText('Filter');
    await user.type(filter, 'attribute1');
    // 1, 10 and 11, matched without regard to case.
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    await user.clear(filter);
    await user.type(filter, 'Salary');
    expect(screen.getByText('Nothing matches Salary.')).toBeInTheDocument();
  });

  it('has no filter for a handful, and says when there is nothing to offer', async () => {
    const user = userEvent.setup();
    render(<Field options={[]} />);
    await user.click(screen.getByRole('button', { name: 'Starts again at 1 on' }));
    expect(screen.queryByLabelText('Filter')).toBeNull();
    expect(screen.getByText('Nothing to choose from.')).toBeInTheDocument();
  });

  it('offers an answer that is no longer on the list, saying what it is', async () => {
    const user = userEvent.setup();
    render(
      <Field
        options={[...OPTIONS, { value: 'PERSON_NUM', note: 'not an attribute of Worker' }]}
        initial={['PERSON_NUM']}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Starts again at 1 on' }));
    expect(screen.getByRole('checkbox', { name: /PERSON_NUM.*not an attribute of Worker/ })).toBeChecked();
  });
});
