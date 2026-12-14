/**
 * DataTable: column defs, sortable headers (aria-sort), sticky header, optional selection, row activation, skeleton rows,
 * empty slot, truncation, horizontal scroll on narrow screens (edge fades show which side has more, first column stays pinned), and windowed rendering for long lists.
 *   <DataTable caption="Runs" rows={runs} rowKey={(r) => r.id} onRowActivate={(r) => navigate(`/app/runs/${r.id}`)}
 *     columns={[{ key: 'name', header: 'Run', cell: (r) => r.name, sortValue: (r) => r.name, truncate: true },
 *               { key: 'total', header: 'Total', cell: (r) => money(r.total), align: 'right', sortValue: (r) => r.total }]}
 *     loading={q.loading} empty={<EmptyState title="No runs yet" />} maxHeight={560} />
 *   Server sort: pass sort + onSortChange (rows are then shown as given). Selection: selected + onSelectedChange.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Checkbox } from './Checkbox';
import { IconSort } from './icons';
import { cx } from './util';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number | null | undefined;
  sortable?: boolean;
  align?: 'left' | 'right';
  width?: number | string;
  truncate?: boolean;
  title?: (row: T) => string;
  /** Hide this column on narrow screens (under 640px) to keep the table readable. */
  hideNarrow?: boolean;
}
export interface SortState { key: string; dir: 'asc' | 'desc' }

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  caption?: string;
  sort?: SortState | null;
  defaultSort?: SortState;
  onSortChange?: (s: SortState | null) => void;
  selected?: ReadonlySet<string>;
  onSelectedChange?: (s: Set<string>) => void;
  onRowActivate?: (row: T) => void;
  activeKey?: string;
  loading?: boolean;
  skeletonRows?: number;
  empty?: ReactNode;
  maxHeight?: number;
  /** Fixed row height in px; turns on windowed rendering past `virtualizeOver` rows. */
  rowHeight?: number;
  virtualizeOver?: number;
  className?: string;
}

const OVERSCAN = 8;

export function DataTable<T>(p: DataTableProps<T>) {
  const { columns, rows, rowKey, caption, onRowActivate, loading, skeletonRows = 6, empty, maxHeight, rowHeight = 41, virtualizeOver = 200, selected, onSelectedChange, activeKey } = p;
  const [innerSort, setInnerSort] = useState<SortState | null>(p.defaultSort ?? null);
  const sort = p.sort !== undefined ? p.sort : innerSort;
  const manual = !!p.onSortChange;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [edge, setEdge] = useState({ l: false, r: false });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const l = el.scrollLeft > 1, r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdge((o) => (o.l === l && o.r === r ? o : { l, r }));
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => ro?.disconnect();
  }, [measure]);

  const sorted = useMemo(() => {
    if (manual || !sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const v = col.sortValue;
    const m = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * m;
    });
  }, [rows, sort, columns, manual]);

  const toggleSort = (key: string) => {
    const next: SortState | null = sort?.key !== key ? { key, dir: 'asc' } : sort.dir === 'asc' ? { key, dir: 'desc' } : null;
    if (p.sort === undefined) setInnerSort(next);
    p.onSortChange?.(next);
  };

  const selectable = !!onSelectedChange;
  const keys = sorted.map(rowKey);
  const nSel = selected ? keys.filter((k) => selected.has(k)).length : 0;
  const toggleRow = (k: string) => {
    const s = new Set(selected);
    if (s.has(k)) s.delete(k); else s.add(k);
    onSelectedChange?.(s);
  };
  const toggleAll = () => {
    const s = new Set(selected);
    if (nSel === keys.length) keys.forEach((k) => s.delete(k)); else keys.forEach((k) => s.add(k));
    onSelectedChange?.(s);
  };

  const windowed = !!maxHeight && sorted.length > virtualizeOver && !loading;
  let start = 0, end = sorted.length;
  if (windowed) {
    start = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
    end = Math.min(sorted.length, Math.ceil((scrollTop + maxHeight) / rowHeight) + OVERSCAN);
  }

  const activate = (row: T, e: MouseEvent | KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('a,button,input,label,select,textarea,[role=checkbox]')) return;
    onRowActivate?.(row);
  };
  const ncols = columns.length + (selectable ? 1 : 0);
  const busy = loading && !rows.length;

  return (
    <div className={cx('ui-tshell', edge.l && 'has-l', edge.r && 'has-r', selectable && 'is-selectable')}>
    <div ref={scroller} className={cx('ui-table-wrap', !!maxHeight && 'is-scroll', p.className)} style={maxHeight ? { maxHeight } : undefined}
      onScroll={(e) => { measure(); if (windowed) setScrollTop(e.currentTarget.scrollTop); }} tabIndex={maxHeight ? 0 : undefined}
      role={maxHeight ? 'region' : undefined} aria-label={maxHeight ? caption ?? 'Table' : undefined}>
      <table className="ui-table" aria-busy={loading || undefined} aria-rowcount={windowed ? sorted.length + 1 : undefined}>
        {caption && <caption className="ui-sr">{caption}</caption>}
        <colgroup>
          {selectable && <col className="ui-col-sel" />}
          {columns.map((c) => <col key={c.key} className={cx(c.hideNarrow && 'ui-hn')} style={c.width !== undefined ? { width: c.width } : undefined} />)}
        </colgroup>
        <thead>
          <tr>
            {selectable && (
              <th scope="col" className="ui-td-sel">
                <Checkbox aria-label="Select all rows" checked={!!keys.length && nSel === keys.length} indeterminate={nSel > 0 && nSel < keys.length} onChange={toggleAll} disabled={!keys.length} />
              </th>
            )}
            {columns.map((c, ci) => {
              const can = c.sortable ?? !!c.sortValue;
              const dir = sort?.key === c.key ? sort.dir : null;
              return (
                <th key={c.key} scope="col" className={cx(c.align === 'right' && 'is-r', ci === 0 && 'is-first', c.hideNarrow && 'ui-hn')}
                  aria-sort={can ? (dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none') : undefined}>
                  {can
                    ? <button type="button" className={cx('ui-th-sort', dir && 'is-on')} onClick={() => toggleSort(c.key)}>{c.header}<IconSort dir={dir} /></button>
                    : c.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {busy && Array.from({ length: skeletonRows }, (_, i) => (
            <tr key={`sk${i}`} className="ui-tr-sk" aria-hidden="true">
              {Array.from({ length: ncols }, (_, j) => <td key={j}><span className={cx('ui-sk', `ui-sk-w${(i + j) % 4}`)} /></td>)}
            </tr>
          ))}
          {!busy && !sorted.length && <tr><td colSpan={ncols} className="ui-td-empty">{empty ?? <span className="ui-dim">Nothing to show.</span>}</td></tr>}
          {windowed && start > 0 && <tr aria-hidden="true" className="ui-tr-pad"><td colSpan={ncols} style={{ height: start * rowHeight }} /></tr>}
          {!busy && sorted.slice(start, end).map((row, i) => {
            const k = keys[start + i]!;
            const on = selected?.has(k);
            return (
              <tr key={k} aria-selected={selectable ? !!on : undefined} aria-rowindex={windowed ? start + i + 2 : undefined}
                className={cx(onRowActivate && 'is-act', on && 'is-sel', activeKey === k && 'is-cur')}
                tabIndex={onRowActivate ? 0 : undefined}
                onClick={onRowActivate ? (e) => activate(row, e) : undefined}
                onKeyDown={onRowActivate ? (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); activate(row, e); } } : undefined}>
                {selectable && <td className="ui-td-sel"><Checkbox aria-label="Select row" checked={!!on} onChange={() => toggleRow(k)} /></td>}
                {columns.map((c, ci) => {
                  const v = c.cell(row);
                  const title = c.title?.(row) ?? (c.truncate && (typeof v === 'string' || typeof v === 'number') ? String(v) : undefined);
                  return <td key={c.key} className={cx(c.align === 'right' && 'is-r', c.truncate && 'is-trunc', ci === 0 && 'is-first', c.hideNarrow && 'ui-hn')} title={title}>{c.truncate ? <span className="ui-trunc">{v}</span> : v}</td>;
                })}
              </tr>
            );
          })}
          {windowed && end < sorted.length && <tr aria-hidden="true" className="ui-tr-pad"><td colSpan={ncols} style={{ height: (sorted.length - end) * rowHeight }} /></tr>}
        </tbody>
      </table>
    </div>
    </div>
  );
}
