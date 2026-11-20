/* The question behind "+ New rule".
 *
 * What is worth testing is that both answers are offered and that neither is
 * taken for the person: the dialog decides nothing, it only says which of
 * the two things is happening next.
 */

import { ToastProvider } from '@charlie/ui';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { RuleStart } from './RuleStart';

function open() {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <RuleStart onPick={onPick} onClose={onClose} />
    </ToastProvider>,
  );
  return { onPick, onClose };
}

describe('how a rule arrives', () => {
  it('offers both ways, with the one that is not obvious explained', () => {
    open();
    expect(screen.getByRole('button', { name: /Write it here/ })).toBeInTheDocument();
    const file = screen.getByRole('button', { name: /Import from a file/ });
    // Somebody who has never exported one has to be told what the file is
    // and what it carries, or the choice reads as two words.
    expect(file).toHaveTextContent('.json file of rules exported from a Charlie console');
    expect(file).toHaveTextContent('bind variables');
  });

  it('writes nothing itself: it says which of the two is next', async () => {
    const { onPick } = open();
    await userEvent.click(screen.getByRole('button', { name: /Write it here/ }));
    expect(onPick).toHaveBeenCalledWith('write');
  });

  it('leads to the file when that is the answer', async () => {
    const { onPick } = open();
    await userEvent.click(screen.getByRole('button', { name: /Import from a file/ }));
    expect(onPick).toHaveBeenCalledWith('file');
  });

  it('leaves without choosing', async () => {
    const { onPick, onClose } = open();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });
});
