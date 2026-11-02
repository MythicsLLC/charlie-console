/* The rules that make saving without a button safe.
 *
 * All four are about not making a mess of somebody's record: don't send what
 * has not changed, don't send what the form knows will be refused, don't let
 * two saves race, and don't swallow one that failed. */

import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAutosave } from './useAutosave';

interface Form {
  name: string;
}

const held = () => {
  let settle: (value: unknown) => void = () => {};
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  return { promise, settle: () => settle(undefined) };
};

describe('autosave', () => {
  it('sends nothing for values that have not changed', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useAutosave<Form>({ initial: { name: 'Priya' }, save }));

    act(() => result.current.flush({ name: 'Priya' }));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe('clean');
  });

  it('sends a change once, and says when it landed', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useAutosave<Form>({ initial: { name: 'Priya' }, save }));

    act(() => result.current.flush({ name: 'Priya Kaur' }));
    await waitFor(() => expect(result.current.state.kind).toBe('saved'));
    expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'Priya Kaur' });
    expect(result.current.state.at).toBeInstanceOf(Date);

    // And the same values again are not a change.
    act(() => result.current.flush({ name: 'Priya Kaur' }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('holds back what the form says the server will refuse', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useAutosave<Form>({
        initial: { name: 'Priya' },
        can: (values) => (values.name ? '' : 'a name is needed'),
        save,
      }),
    );

    act(() => result.current.flush({ name: '' }));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ kind: 'blocked', message: 'a name is needed' });
  });

  it('does not let two saves race: the latest goes after the one in flight', async () => {
    const first = held();
    const save = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const { result } = renderHook(() => useAutosave<Form>({ initial: { name: 'a' }, save }));

    act(() => result.current.flush({ name: 'ab' }));
    expect(result.current.state.kind).toBe('saving');
    // Two more while the first is away: only the last of them is worth sending.
    act(() => result.current.flush({ name: 'abc' }));
    act(() => result.current.flush({ name: 'abcd' }));
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.settle();
      await first.promise;
    });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ name: 'abcd' });
  });

  it('keeps a failed save unsaved, and says what went wrong', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Pod is unreachable')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useAutosave<Form>({ initial: { name: 'a' }, save }));

    act(() => result.current.flush({ name: 'b' }));
    await waitFor(() => expect(result.current.state).toMatchObject({ kind: 'failed', message: 'Pod is unreachable' }));
    // Still unsaved, so the next field left tries it again rather than
    // reading as though it had gone in.
    expect(result.current.dirty({ name: 'b' })).toBe(true);

    act(() => result.current.flush({ name: 'b' }));
    await waitFor(() => expect(result.current.state.kind).toBe('saved'));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('takes values as already saved when something else wrote them', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useAutosave<Form>({ initial: { name: 'a' }, save }));

    act(() => result.current.seed({ name: 'written elsewhere' }));
    act(() => result.current.flush({ name: 'written elsewhere' }));
    expect(save).not.toHaveBeenCalled();
  });
});
