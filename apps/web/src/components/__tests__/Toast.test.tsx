// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, toast } from '../Toast';

beforeEach(() => { vi.useFakeTimers(); render(<ToastProvider />); });
afterEach(() => { act(() => toast.dismiss()); cleanup(); vi.useRealTimers(); });

describe('Toast', () => {
  it('announces success and info politely and errors assertively', () => {
    const polite = screen.getByRole('status');
    const loud = screen.getByRole('alert');
    expect(polite.getAttribute('aria-live')).toBe('polite');
    expect(loud.getAttribute('aria-live')).toBe('assertive');
    act(() => { toast.success('Run approved'); toast.info('Copied'); toast.error('Could not save'); });
    expect(polite.textContent).toContain('Run approved');
    expect(polite.textContent).toContain('Copied');
    expect(loud.textContent).toContain('Could not save');
    expect(polite.textContent).not.toContain('Could not save');
  });

  it('auto-dismisses, and pauses while hovered', () => {
    act(() => { toast.success('Saved', { duration: 1000 }); });
    const region = screen.getByRole('status').parentElement!;
    fireEvent.mouseEnter(region);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByText('Saved')).not.toBeNull();
    fireEvent.mouseLeave(region);
    act(() => { vi.advanceTimersByTime(1100); });
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('runs the action and closes', () => {
    const onClick = vi.fn();
    act(() => { toast.error('Could not reach Xero', { action: { label: 'Retry', onClick } }); });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onClick).toHaveBeenCalled();
    expect(screen.queryByText('Could not reach Xero')).toBeNull();
  });

  it('promise swaps loading for the result in place', async () => {
    let resolve!: (v: number) => void;
    act(() => { void toast.promise(new Promise<number>((r) => { resolve = r; }), { loading: 'Approving', success: (n) => `Approved ${n}`, error: 'Failed' }); });
    expect(screen.getByRole('status').textContent).toContain('Approving');
    await act(async () => { resolve(3); await Promise.resolve(); });
    expect(screen.getByRole('status').textContent).toContain('Approved 3');
    expect(screen.queryByText('Approving')).toBeNull();
  });
});
