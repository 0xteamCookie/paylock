// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePaginatedQuery, type CursorPage } from '../usePaginatedQuery';

const pages: Record<string, CursorPage<number>> = {
  '': { items: [1], nextCursor: 'c2', total: 3 },
  c2: { items: [2], nextCursor: 'c3', total: 3 },
  c3: { items: [3], nextCursor: null, total: 3 },
};
const fetchPage = vi.fn(async (p: { cursor?: string }) => pages[p.cursor ?? ''] as CursorPage<number>);

beforeEach(() => { history.replaceState(null, '', '/app/runs'); fetchPage.mockClear(); });
afterEach(cleanup);

describe('usePaginatedQuery urlParam', () => {
  it('writes the page and cursor to the URL and walks Back', async () => {
    const { result } = renderHook(() => usePaginatedQuery(fetchPage, { urlParam: 'page' }));
    await waitFor(() => expect(result.current.items).toEqual([1]));
    act(() => result.current.next());
    await waitFor(() => expect(result.current.items).toEqual([2]));
    expect(location.search).toBe('?page=2%3Ac2');
    act(() => result.current.prev());
    await waitFor(() => expect(result.current.items).toEqual([1]));
    expect(location.search).toBe('');
  });

  it('opens on the page in the URL after a reload and Previous goes to page 1', async () => {
    history.replaceState(null, '', '/app/runs?page=3%3Ac3');
    const { result } = renderHook(() => usePaginatedQuery(fetchPage, { urlParam: 'page' }));
    await waitFor(() => expect(result.current.items).toEqual([3]));
    expect(result.current.page).toBe(3);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage.mock.calls[0]?.[0]).toMatchObject({ cursor: 'c3' });
    act(() => result.current.prev());
    await waitFor(() => expect(result.current.items).toEqual([1]));
    expect(location.search).toBe('');
  });

  it('clears the cursor when the filters change', async () => {
    history.replaceState(null, '', '/app/runs?page=2%3Ac2');
    let status = 'a';
    const { result, rerender } = renderHook(() => usePaginatedQuery(fetchPage, { urlParam: 'page', deps: [status] }));
    await waitFor(() => expect(result.current.items).toEqual([2]));
    status = 'b';
    rerender();
    await waitFor(() => expect(result.current.items).toEqual([1]));
    expect(location.search).toBe('');
    expect(result.current.page).toBe(1);
  });
});
