// Query parsing, opaque keyset cursors and the page envelope shared by every list endpoint.
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export class BadQuery extends Error {}

export interface Page<T> { items: T[]; nextCursor: string | null; total: number }
export interface PageQuery {
  /** 'page' returns the envelope, 'array' the bare items (the shape clients had before pagination). */
  mode: 'page' | 'array';
  limit: number;
  cursor?: [string | number, string];
  sort: string;
  desc: boolean;
}

export interface SortSpec { cols: Record<string, string>; default: string }

const truthy = (v: string | null): boolean => v === 'true' || v === '1';
export const flag = (p: URLSearchParams, k: string): boolean => truthy(p.get(k));
export const param = (p: URLSearchParams, k: string): string | undefined => p.get(k)?.trim() || undefined;

export function encodeCursor(sort: string, v: string | number, uid: string): string {
  return Buffer.from(JSON.stringify([sort, v, uid])).toString('base64url');
}

export function parsePageQuery(p: URLSearchParams, spec: SortSpec, legacyLimit = -1): PageQuery {
  const rawSort = param(p, 'sort') ?? spec.default;
  const desc = rawSort.startsWith('-');
  const sort = desc ? rawSort.slice(1) : rawSort;
  if (!(sort in spec.cols)) throw new BadQuery(`sort must be one of: ${Object.keys(spec.cols).join(', ')} (prefix - for descending).`);

  const format = p.get('format');
  if (format !== null && format !== 'page' && format !== 'array') throw new BadQuery('format must be page or array.');
  const rawLimit = p.get('limit');
  let limit: number;
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) throw new BadQuery('limit must be a positive integer.');
    limit = Math.min(Number(rawLimit), MAX_LIMIT);
  } else limit = DEFAULT_LIMIT;

  const rawCursor = p.get('cursor');
  const mode = format === 'array' ? 'array' : rawLimit !== null || rawCursor !== null || format === 'page' ? 'page' : 'array';
  const q: PageQuery = { mode, limit: mode === 'array' && rawLimit === null ? legacyLimit : limit, sort, desc: rawSort.startsWith('-') };
  if (rawCursor) {
    try {
      const [s, v, u] = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as [string, string | number, string];
      if (typeof u !== 'string' || (typeof v !== 'string' && typeof v !== 'number')) throw new Error('shape');
      if (s !== rawSort) throw new BadQuery('cursor was issued for a different sort.');
      q.cursor = [v, u];
    } catch (e) {
      throw e instanceof BadQuery ? e : new BadQuery('cursor is not valid.');
    }
  }
  return q;
}

/** A from/to value as a UTC timestamp. A bare date means the start (from) or the end (to) of that day. */
export function parseWhen(v: string | undefined, end: boolean): string | undefined {
  if (!v) return undefined;
  const s = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : v;
  if (Number.isNaN(Date.parse(s))) throw new BadQuery('from and to must be ISO dates.');
  return new Date(s).toISOString();
}

export const likeTerm = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** In-memory paging for small lists (people), with the same cursor and envelope. */
export function pageArray<T>(rows: T[], q: PageQuery, key: (r: T) => string | number, uid: (r: T) => string): Page<T> | T[] {
  const dir = q.desc ? -1 : 1;
  const cmp = (a: [string | number, string], b: [string | number, string]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) * dir;
  const keyed = rows.map((r) => ({ r, k: [key(r), uid(r)] as [string | number, string] })).sort((a, b) => cmp(a.k, b.k));
  if (q.mode === 'array') return keyed.map((x) => x.r);
  const after = q.cursor ? keyed.filter((x) => cmp(x.k, q.cursor!) > 0) : keyed;
  const items = after.slice(0, q.limit);
  const last = items[items.length - 1];
  return { items: items.map((x) => x.r), nextCursor: after.length > q.limit && last ? encodeCursor(`${q.desc ? '-' : ''}${q.sort}`, last.k[0], last.k[1]) : null, total: rows.length };
}
