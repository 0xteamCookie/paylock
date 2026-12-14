/**
 * usePaginatedQuery: cursor paging over APIs shaped `?limit=&cursor=` -> { items, nextCursor, total }.
 *   const q = usePaginatedQuery((p, signal) => api.listRunsPage(p, signal), { pageSize: 50, deps: [status] });
 *   <DataTable rows={q.items} loading={q.loading} ... />  <Pagination {...q.pagination} />
 *   Option urlParam ('page') keeps the position in the URL as ?page=3:<cursor>; filter/size changes clear it, Back/Forward walk it.
 *   After a reload on a deep page Previous returns to page 1 (earlier cursors are not in the URL).
 *   Keeps a stack of cursors, so Previous works without a server "prev" cursor. Changing deps or page size goes back to page 1.
 *   cursorQuery({ limit, cursor }) builds the "?limit=50&cursor=abc" string.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaginationProps } from './Pagination';
import { useUrlState } from './useUrlState';

export interface CursorPage<T> { items: T[]; nextCursor: string | null; total?: number }
export interface CursorParams { limit: number; cursor?: string }

export function cursorQuery(p: CursorParams, extra: Record<string, string | number | undefined> = {}): string {
  const q = new URLSearchParams();
  q.set('limit', String(p.limit));
  if (p.cursor) q.set('cursor', p.cursor);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') q.set(k, String(v));
  return `?${q.toString()}`;
}

/** URL value "3:abc" = page 3 at cursor "abc" (cursors are opaque, so the page number rides along for the label). */
function parseUrlPage(v: string | null): { page: number; cursor: string } | null {
  const m = v ? /^(\d+):(.+)$/.exec(v) : null;
  return m && Number(m[1]) > 1 ? { page: Number(m[1]), cursor: m[2] ?? '' } : null;
}

export function usePaginatedQuery<T>(
  fetchPage: (p: CursorParams, signal: AbortSignal) => Promise<CursorPage<T>>,
  { pageSize: initialSize = 50, deps = [] as unknown[], urlParam }: { pageSize?: number; deps?: unknown[]; urlParam?: string } = {},
) {
  const [pageSize, setSize] = useState(initialSize);
  const [localPage, setLocalPage] = useState(1);
  const [urlVal, setUrlVal] = useUrlState(urlParam ?? '__none');
  const fromUrl = urlParam ? parseUrlPage(urlVal) : null;
  const page = urlParam ? fromUrl?.page ?? 1 : localPage;
  const known = useRef<Record<number, string>>({});
  const [data, setData] = useState<CursorPage<T> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcher = useRef(fetchPage);
  fetcher.current = fetchPage;
  const depKey = JSON.stringify(deps);

  const go = useCallback((n: number, push: boolean) => {
    if (!urlParam) { setLocalPage(n); return; }
    const c = known.current[n];
    setUrlVal(n > 1 && c ? `${n}:${c}` : null, { push });
  }, [urlParam, setUrlVal]);

  const cursor = page === 1 ? undefined : urlParam ? fromUrl?.cursor : known.current[page];
  const resetKey = `${depKey}|${pageSize}`;
  const lastKey = useRef(resetKey);
  const skipFetch = useRef(false);
  useEffect(() => {
    if (lastKey.current === resetKey) return;
    lastKey.current = resetKey;
    known.current = {};
    if (urlParam) { if (fromUrl) { skipFetch.current = true; setUrlVal(null); } } else setLocalPage(1);
  }, [resetKey, urlParam, fromUrl, setUrlVal]);

  useEffect(() => {
    if (skipFetch.current) { skipFetch.current = false; return; }
    const ctl = new AbortController();
    setLoading(true); setError(null);
    fetcher.current({ limit: pageSize, ...(cursor ? { cursor } : {}) }, ctl.signal).then(
      (r) => {
        if (ctl.signal.aborted) return;
        setData(r);
        if (cursor) known.current[page] = cursor;
        if (r.nextCursor) known.current[page + 1] = r.nextCursor; else delete known.current[page + 1];
        setLoading(false);
      },
      (e: unknown) => { if (!ctl.signal.aborted) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); } },
    );
    return () => ctl.abort();
  }, [cursor, page, pageSize, tick, depKey]);

  const hasNext = !!data?.nextCursor && !loading;
  const next = useCallback(() => { if (data?.nextCursor) { known.current[page + 1] = data.nextCursor; go(page + 1, true); } }, [data, page, go]);
  // After a reload on a deep page the earlier cursors are unknown, so Previous falls back to page 1.
  const prev = useCallback(() => { if (page > 1) go(known.current[page - 1] || page - 1 === 1 ? page - 1 : 1, true); }, [page, go]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const reset = useCallback(() => { known.current = {}; if (urlParam) setUrlVal(null); else setLocalPage(1); setTick((t) => t + 1); }, [urlParam, setUrlVal]);
  const setPageSize = useCallback((n: number) => setSize(n), []);

  const items = data?.items ?? [];
  const pagination: PaginationProps = {
    mode: 'cursor', page, pageSize, total: data?.total, itemsOnPage: loading ? undefined : items.length, hasNext,
    onPageChange: (p) => (p > page ? next() : prev()), onPageSizeChange: setPageSize, disabled: loading,
  };
  return { items, total: data?.total, page, pageSize, loading, error, hasNext, hasPrev: page > 1, next, prev, reload, reset, setPageSize, pagination };
}
