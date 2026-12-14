// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select, type SelectItems } from '../Select';

afterEach(cleanup);

const OPTS: SelectItems = [
  { value: 'GBP', label: 'Pound' },
  { label: 'Euro area', options: [{ value: 'CHF', label: 'Franc', disabled: true }, { value: 'EUR', label: 'Euro' }] },
  { value: 'USD', label: 'US dollar' },
  { value: 'CAD', label: 'Canadian dollar' },
  { value: 'CNY', label: 'Chinese yuan' },
];

const setup = (onChange = vi.fn()) => {
  render(<form data-testid="f"><Select aria-label="Currency" name="ccy" options={OPTS} onChange={onChange} placeholder="Choose" /></form>);
  const box = screen.getByRole('combobox', { name: 'Currency' });
  box.focus();
  const key = (k: string) => fireEvent.keyDown(box, { key: k });
  const active = () => document.getElementById(box.getAttribute('aria-activedescendant') ?? '')?.textContent;
  return { box, key, active, onChange };
};

describe('Select', () => {
  it('opens with ArrowDown, skips disabled options and selects with Enter', () => {
    const { box, key, active, onChange } = setup();
    expect(box.getAttribute('aria-expanded')).toBe('false');
    key('ArrowDown');
    expect(box.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(active()).toBe('Pound');
    key('ArrowDown');
    expect(active()).toBe('Euro');
    key('End');
    expect(active()).toBe('Chinese yuan');
    key('Home');
    expect(active()).toBe('Pound');
    key('ArrowDown');
    key('Enter');
    expect(onChange).toHaveBeenCalledWith('EUR', expect.objectContaining({ label: 'Euro' }));
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect(box.textContent).toContain('Euro');
    expect(new FormData(screen.getByTestId('f') as HTMLFormElement).get('ccy')).toBe('EUR');
  });

  it('marks disabled options and groups for assistive tech', () => {
    const { key } = setup();
    key('ArrowDown');
    expect(screen.getByRole('option', { name: 'Franc' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('group', { name: 'Euro area' })).toBeTruthy();
  });

  it('typeahead: a letter opens and jumps, repeats cycle, a quick string matches a prefix', () => {
    vi.useFakeTimers();
    const { key, active } = setup();
    key('c');
    expect(active()).toBe('Canadian dollar');
    key('c');
    expect(active()).toBe('Chinese yuan');
    try {
      vi.advanceTimersByTime(600);
      key('u'); key('s');
      expect(active()).toBe('US dollar');
      vi.advanceTimersByTime(600);
      key('f');
      expect(active()).toBe('US dollar');
    } finally { vi.useRealTimers(); }
  });

  it('Escape closes without choosing', () => {
    const { box, key, onChange } = setup();
    key('ArrowDown');
    key('ArrowDown');
    key('Escape');
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect(onChange).not.toHaveBeenCalled();
  });
});
