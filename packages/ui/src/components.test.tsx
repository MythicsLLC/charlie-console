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

  it('shows and then hides the message, and says it once to a screen reader', () => {
    vi.useFakeTimers();
    const { container } = render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    // What is seen is hidden from assistive technology: it stays on the
    // page faded out, and a live region of its own is what announces.
    const seen = container.querySelector('.toast')!;
    const heard = container.querySelector('[aria-live]')!;
    expect(seen).toHaveAttribute('aria-hidden', 'true');

    act(() => screen.getByText('go').click());
    expect(seen).toHaveTextContent('Generated Worker.dat');
    expect(seen).toHaveClass('toast show success');
    expect(heard).toHaveTextContent('Generated Worker.dat');
    // Not an error, so it waits its turn.
    expect(heard).toHaveAttribute('aria-live', 'polite');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(seen).not.toHaveClass('show');
    // And the region lets go of it: a message nobody can see is not one
    // left for a screen reader to find by browsing the page.
    expect(heard).toBeEmptyDOMElement();
  });

  it('interrupts for an error and waits its turn for anything else', () => {
    vi.useFakeTimers();
    function Two() {
      const toast = useToast();
      return (
        <>
          <button onClick={() => toast('Saved')}>ok</button>
          <button onClick={() => toast('SQL rejected', 'error')}>bad</button>
        </>
      );
    }
    render(
      <ToastProvider>
        <Two />
      </ToastProvider>,
    );
    const heard = () => document.querySelector('[aria-live]')!;
    act(() => screen.getByText('bad').click());
    expect(heard()).toHaveTextContent('SQL rejected');
    expect(heard()).toHaveAttribute('aria-live', 'assertive');

    act(() => screen.getByText('ok').click());
    expect(heard()).toHaveTextContent('Saved');
    expect(heard()).toHaveAttribute('aria-live', 'polite');
  });
});
