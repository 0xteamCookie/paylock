/**
 * usePaginatedQuery: cursor paging over APIs shaped `?limit=&cursor=` -> { items, nextCursor, total }.
 *   const q = usePaginatedQuery((p, signal) => api.listRunsPage(p, signal), { pageSize: 50, deps: [status] });
 *   <DataTable rows={q.items} loading={q.loading} ... />  <Pagination {...q.pagination} />
 *   Keeps a stack of cursors, so Previous works without a server "prev" cursor. Changing deps or page size goes back to page 1.
 *   cursorQuery({ limit, cursor }) builds the "?limit=50&cursor=abc" string.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaginationProps } from './Pagination';

export interface CursorPage<T> { items: T[]; nextCursor: string | null; total?: number }
export interface CursorParams { limit: number; cursor?: string }

export function cursorQuery(p: CursorParams, extra: Record<string, string | number | undefined> = {}): string {
  const q = new URLSearchParams();
  q.set('limit', String(p.limit));
  if (p.cursor) q.set('cursor', p.cursor);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') q.set(k, String(v));
  return `?${q.toString()}`;
}

export function usePaginatedQuery<T>(
  fetchPage: (p: CursorParams, signal: AbortSignal) => Promise<CursorPage<T>>,
  { pageSize: initialSize = 50, deps = [] as unknown[] } = {},
) {
  const [pageSize, setSize] = useState(initialSize);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CursorPage<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcher = useRef(fetchPage);
  fetcher.current = fetchPage;
  const depKey = JSON.stringify(deps);

  useEffect(() => { setCursors([undefined]); setPage(1); }, [depKey, pageSize]);

  const cursor = cursors[page - 1];
  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true); setError(null);
    fetcher.current({ limit: pageSize, ...(cursor ? { cursor } : {}) }, ctl.signal).then(
      (r) => {
        if (ctl.signal.aborted) return;
        setData(r);
        setCursors((cs) => { const next = cs.slice(0, page); next[page] = r.nextCursor ?? undefined; return next; });
        setLoading(false);
      },
      (e: unknown) => { if (!ctl.signal.aborted) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); } },
    );
    return () => ctl.abort();
  }, [cursor, page, pageSize, tick, depKey]);

  const hasNext = !!data?.nextCursor && !loading;
  const next = useCallback(() => { if (data?.nextCursor) setPage((p) => p + 1); }, [data]);
  const prev = useCallback(() => setPage((p) => Math.max(1, p - 1)), []);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const reset = useCallback(() => { setCursors([undefined]); setPage(1); setTick((t) => t + 1); }, []);
  const setPageSize = useCallback((n: number) => setSize(n), []);

  const items = data?.items ?? [];
  const pagination: PaginationProps = {
    mode: 'cursor', page, pageSize, total: data?.total, itemsOnPage: loading ? undefined : items.length, hasNext,
    onPageChange: (p) => (p > page ? next() : prev()), onPageSizeChange: setPageSize, disabled: loading,
  };
  return { items, total: data?.total, page, pageSize, loading, error, hasNext, hasPrev: page > 1, next, prev, reload, reset, setPageSize, pagination };
}
