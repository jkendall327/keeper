import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { QuickAdd } from '../QuickAdd.tsx';

function pendingSave() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('QuickAdd pending saves', () => {
  it('keeps a newer draft focused when an earlier save completes', async () => {
    const pending = pendingSave();
    const onCreate = vi.fn(() => pending.promise);
    render(<QuickAdd isMobile={false} autoFocus onCreate={onCreate} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'First note' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({ body: 'First note' });
    act(() => { input.focus(); });
    fireEvent.change(input, { target: { value: 'Still writing' } });
    await act(async () => { pending.resolve(); await pending.promise; });
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Still writing');
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('preserves both the failed note and newer typing and allows retry', async () => {
    const pending = pendingSave();
    const onCreate = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    render(<QuickAdd isMobile={false} autoFocus onCreate={onCreate} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'First note' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'New draft' } });
    await act(async () => { pending.reject(new Error('Offline')); await pending.promise.catch(() => undefined); });
    expect(input).toHaveValue('First note\nNew draft');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save note');
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); await Promise.resolve(); });
    expect(onCreate).toHaveBeenLastCalledWith({ body: 'First note\nNew draft' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not submit Enter while composing text', () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(<QuickAdd isMobile={false} autoFocus onCreate={onCreate} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '日本語' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onCreate).not.toHaveBeenCalled();
    expect(input).toHaveValue('日本語');
  });
});
