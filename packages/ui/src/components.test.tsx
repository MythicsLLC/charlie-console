import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button, IconButton, Pill, ToastProvider, useToast } from './index';

describe('Button', () => {
  it('maps variants onto the mockup classes', () => {
    render(
      <Button variant="primary" size="sm">
        Generate HDL
      </Button>,
    );
    expect(screen.getByRole('button', { name: 'Generate HDL' }).className).toBe('btn btn-primary btn-sm');
  });

  it('stays visible but disabled with the reason as its tooltip', () => {
    render(<Button blockedReason="Validate a component of Worker first">Generate HDL</Button>);
    const button = screen.getByRole('button', { name: 'Generate HDL' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Validate a component of Worker first');
  });
});

describe('IconButton', () => {
  it('is named for assistive tech', () => {
    render(<IconButton label="Hide navigation">☰</IconButton>);
    expect(screen.getByRole('button', { name: 'Hide navigation' })).toHaveClass('icon-btn');
  });
});

describe('Pill', () => {
  it('pairs the colour with a dot and a word', () => {
    const { container } = render(
      <Pill tone="success" dot>
        Passed
      </Pill>,
    );
    expect(container.querySelector('.pill.success .pill-dot')).not.toBeNull();
    expect(container.textContent).toBe('Passed');
  });
});

describe('Toast', () => {
  afterEach(() => vi.useRealTimers());

  function Trigger() {
    const toast = useToast();
    return <button onClick={() => toast('Generated Worker.dat', 'success')}>go</button>;
  }

  it('shows and then hides the message', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    act(() => screen.getByText('go').click());
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Generated Worker.dat');
    expect(toast).toHaveClass('toast show success');
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(toast).not.toHaveClass('show');
  });
});
