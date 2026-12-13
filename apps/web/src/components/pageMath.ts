/** Pure pagination maths, shared by Pagination and usePaginatedQuery. Pages are 1-based. */

export const nf = new Intl.NumberFormat('en-GB');

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}

export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(Math.max(1, Math.floor(page) || 1), pageCount(total, pageSize));
}

/** 1-based inclusive item range on a page; from is 0 when there is nothing to show. */
export function pageRange(page: number, pageSize: number, total?: number, itemsOnPage?: number): { from: number; to: number } {
  const start = (Math.max(1, page) - 1) * pageSize;
  const count = itemsOnPage ?? (total === undefined ? pageSize : Math.max(0, Math.min(pageSize, total - start)));
  if (count <= 0) return { from: 0, to: 0 };
  return { from: start + 1, to: start + count };
}

/** "1–50 of 1,234", "51–100" when the total is unknown, "0 of 0" when empty. */
export function rangeLabel(page: number, pageSize: number, total?: number, itemsOnPage?: number): string {
  const { from, to } = pageRange(page, pageSize, total, itemsOnPage);
  if (!from) return total === undefined ? 'No results' : `0 of ${nf.format(total)}`;
  return `${nf.format(from)}–${nf.format(to)}${total === undefined ? '' : ` of ${nf.format(total)}`}`;
}

/** Page buttons with gaps: [1, 'gap', 4, 5, 6, 'gap', 20]. Always shows first, last and `siblings` around the current page. */
export function pageItems(page: number, count: number, siblings = 1): (number | 'gap')[] {
  const span = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (count <= siblings * 2 + 5) return span(1, count);
  const block = siblings * 2 + 3;
  if (page <= siblings + 3) return [...span(1, block), 'gap', count];
  if (page >= count - siblings - 2) return [1, 'gap', ...span(count - block + 1, count)];
  return [1, 'gap', ...span(page - siblings, page + siblings), 'gap', count];
}
