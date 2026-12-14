// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from '../Dialog';

afterEach(cleanup);

function Harness({ onClose = () => undefined, busy = false }: { onClose?: () => void; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <Dialog open={open} busy={busy} onClose={() => { onClose(); setOpen(false); }} title="Rename run"
        footer={<><button>Cancel</button><button>Save</button></>}>
        <input aria-label="Name" />
      </Dialog>
    </>
  );
}

const tab = (shift = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey: shift });

describe('Dialog', () => {
  it('is a labelled modal and focuses the first field, not the close button', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Open'));
    const dlg = screen.getByRole('dialog', { name: 'Rename run' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('traps Tab inside the dialog in both directions', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Open'));
    const close = screen.getByRole('button', { name: 'Close' });
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    tab();
    expect(document.activeElement).toBe(close);
    tab(true);
    expect(document.activeElement).toBe(save);
  });

  it('closes on Escape, unlocks scroll and returns focus to the opener', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByText('Open');
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('');
  });

  it('ignores Escape while busy', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} busy />);
    fireEvent.click(screen.getByText('Open'));
    act(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
