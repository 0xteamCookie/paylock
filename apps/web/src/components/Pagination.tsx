/**
 * Pagination for page-numbered lists and cursor lists. Shows "1–50 of 1,234" and an optional page size select.
 *   <Pagination page={page} pageSize={50} total={1234} onPageChange={setPage} onPageSizeChange={setSize} />
 *   Cursor lists (no page jumps): <Pagination mode="cursor" page={q.page} pageSize={q.pageSize} total={q.total}
 *     itemsOnPage={q.items.length} hasNext={q.hasNext} onPageChange={(p) => (p > q.page ? q.next() : q.prev())} />
 *   Pages are 1-based. usePaginatedQuery returns props for this: <Pagination {...q.pagination} />.
 */
import { useId } from 'react';
import { IconLeft, IconRight } from './icons';
import { pageCount, pageItems, rangeLabel } from './pageMath';
import { Select } from './Select';
import { cx } from './util';

export interface PaginationProps {
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  total?: number;
  mode?: 'page' | 'cursor';
  hasNext?: boolean;
  itemsOnPage?: number;
  pageSizes?: number[];
  onPageSizeChange?: (size: number) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

export function Pagination({ page, pageSize, onPageChange, total, mode = total === undefined ? 'cursor' : 'page', hasNext, itemsOnPage, pageSizes = [25, 50, 100], onPageSizeChange, disabled, label = 'Pagination', className }: PaginationProps) {
  const sizeId = useId();
  const count = total === undefined ? undefined : pageCount(total, pageSize);
  const canPrev = page > 1;
  const canNext = hasNext ?? (count !== undefined && page < count);
  return (
    <nav className={cx('ui-pager', className)} aria-label={label}>
      <span className="ui-pager-range" aria-live="polite">{rangeLabel(page, pageSize, total, itemsOnPage)}</span>
      <div className="ui-pager-r">
        {onPageSizeChange && (
          <span className="ui-pager-size">
            <span className="ui-pager-k" id={sizeId}>Rows</span>
            <Select size="sm" aria-labelledby={sizeId} value={String(pageSize)} disabled={disabled}
              options={pageSizes.map((s) => ({ value: String(s), label: String(s) }))} onChange={(v) => onPageSizeChange(Number(v))} />
          </span>
        )}
        <div className="ui-pager-btns">
          <button type="button" className="ui-pg" aria-label="Previous page" disabled={disabled || !canPrev} onClick={() => onPageChange(page - 1)}><IconLeft /></button>
          {mode === 'page' && count !== undefined && pageItems(page, count).map((it, i) => it === 'gap'
            ? <span key={`g${i}`} className="ui-pg-gap" aria-hidden="true">…</span>
            : <button key={it} type="button" className="ui-pg" aria-label={`Page ${it}`} aria-current={it === page ? 'page' : undefined}
                disabled={disabled} onClick={() => it !== page && onPageChange(it)}>{it}</button>)}
          {mode === 'cursor' && <span className="ui-pg-cur" aria-label={`Page ${page}`}>{page}</span>}
          <button type="button" className="ui-pg" aria-label="Next page" disabled={disabled || !canNext} onClick={() => onPageChange(page + 1)}><IconRight /></button>
        </div>
      </div>
    </nav>
  );
}
