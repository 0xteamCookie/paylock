/** Shared state for the paged list screens: debounced URL search, URL sort, auto refresh and run names. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { pagedApi } from './api';
import { useLoad } from './load';
import { useUrlState } from '../components/useUrlState';
import type { SortState } from '../components/DataTable';

/** A search box value kept in `?q=`. The URL updates 300 ms after the last keystroke. */
export function useSearchParam(param = 'q'): [string, (v: string) => void] {
  const [url, setUrl] = useUrlState(param);
  const [text, setText] = useState(url ?? '');
  const textRef = useRef(text);
  textRef.current = text;
  useEffect(() => { if (textRef.current.trim() !== (url ?? '')) setText(url ?? ''); }, [url]);
  useEffect(() => {
    const t = setTimeout(() => { const v = text.trim(); if (v !== (url ?? '')) setUrl(v || null); }, 300);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return [text, setText];
}

/** Server sort kept in `?sort=field` or `?sort=-field`. Unknown fields fall back to the default. */
export function useSortParam(keys: string[], def: SortState) {
  const [raw, setRaw] = useUrlState('sort');
  const sort = useMemo<SortState>(() => {
    const dir = raw?.startsWith('-') ? 'desc' : 'asc';
    const key = raw?.replace(/^-/, '') ?? '';
    return keys.includes(key) ? { key, dir } : def;
  }, [raw]); // eslint-disable-line react-hooks/exhaustive-deps
  const onSortChange = (s: SortState | null) => setRaw(s ? `${s.dir === 'desc' ? '-' : ''}${s.key}` : null);
  return { sort, onSortChange, param: `${sort.dir === 'desc' ? '-' : ''}${sort.key}` };
}

/** Calls reload every `ms` while the tab is visible. */
export function useAutoRefresh(reload: () => void, ms = 30000) {
  const fn = useRef(reload);
  fn.current = reload;
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) fn.current(); }, ms);
    return () => clearInterval(t);
  }, [ms]);
}

/** Names of the 200 newest runs by id. Rows for older runs fall back to the id. */
export function useRunNames(): (id: string) => string {
  const runs = useLoad(() => pagedApi.runs({ limit: 200 }, { sort: '-startedAt' }), []);
  const map = useMemo(() => new Map((runs.data?.items ?? []).map((r) => [r.id, r.name])), [runs.data]);
  return (id) => map.get(id) ?? id;
}
