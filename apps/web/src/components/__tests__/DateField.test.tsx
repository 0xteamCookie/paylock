// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DateField } from '../DateField';
import { addMonths, monthGrid } from '../dateMath';

describe('dateMath', () => {
  it('clamps month ends and builds six Monday-first weeks', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    const g = monthGrid('2026-12-14');
    expect(g).toHaveLength(6);
    expect(g[0]![0]).toBe('2026-11-30');
  });
});

afterEach(cleanup);

describe('DateField', () => {
  it('commits typed valid dates and ignores partial or out-of-range ones', () => {
    const onChange = vi.fn();
    render(<DateField aria-label="From" value="" max="2026-12-31" onChange={onChange} />);
    const input = screen.getByLabelText('From') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2026-12' } });
    fireEvent.change(input, { target: { value: '2027-01-05' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '2026-12-05' } });
    expect(onChange).toHaveBeenCalledWith('2026-12-05');
  });

  it('opens the calendar, moves with arrows, picks with Enter and Esc closes', () => {
    const onChange = vi.fn();
    render(<DateField aria-label="From" value="2026-12-14" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /open calendar/ }));
    const day = screen.getByRole('button', { name: /^Monday, 14 December 2026$/ });
    expect(document.activeElement).toBe(day);
    fireEvent.keyDown(day, { key: 'ArrowRight' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2026-12-15');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /open calendar/ }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('From'));
  });
});
