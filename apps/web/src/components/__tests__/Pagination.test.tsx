// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pagination } from '../Pagination';
import { clampPage, pageCount, pageItems, pageRange, rangeLabel } from '../pageMath';

afterEach(cleanup);

describe('pagination maths', () => {
  it('counts pages', () => {
    expect(pageCount(1234, 50)).toBe(25);
    expect(pageCount(1250, 50)).toBe(25);
    expect(pageCount(0, 50)).toBe(1);
    expect(clampPage(99, 1234, 50)).toBe(25);
    expect(clampPage(0, 1234, 50)).toBe(1);
  });
  it('labels ranges', () => {
    expect(rangeLabel(1, 50, 1234)).toBe('1–50 of 1,234');
    expect(rangeLabel(25, 50, 1234)).toBe('1,201–1,234 of 1,234');
    expect(rangeLabel(2, 50)).toBe('51–100');
    expect(rangeLabel(3, 50, undefined, 12)).toBe('101–112');
    expect(rangeLabel(1, 50, 0)).toBe('0 of 0');
    expect(pageRange(26, 50, 1234)).toEqual({ from: 0, to: 0 });
  });
  it('builds page buttons with gaps of constant length', () => {
    expect(pageItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageItems(1, 25)).toEqual([1, 2, 3, 4, 5, 'gap', 25]);
    expect(pageItems(4, 25)).toEqual([1, 2, 3, 4, 5, 'gap', 25]);
    expect(pageItems(5, 25)).toEqual([1, 'gap', 4, 5, 6, 'gap', 25]);
    expect(pageItems(22, 25)).toEqual([1, 'gap', 21, 22, 23, 24, 25]);
    expect(pageItems(25, 25)).toEqual([1, 'gap', 21, 22, 23, 24, 25]);
  });
});

describe('Pagination', () => {
  it('marks the current page and moves on click', () => {
    const go = vi.fn();
    render(<Pagination page={5} pageSize={50} total={1234} onPageChange={go} />);
    expect(screen.getByText('201–250 of 1,234')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Page 5' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(go).toHaveBeenLastCalledWith(6);
    fireEvent.click(screen.getByRole('button', { name: 'Page 25' }));
    expect(go).toHaveBeenLastCalledWith(25);
  });
  it('disables Previous on the first page and Next without a cursor', () => {
    render(<Pagination mode="cursor" page={1} pageSize={50} hasNext={false} onPageChange={() => undefined} />);
    expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
