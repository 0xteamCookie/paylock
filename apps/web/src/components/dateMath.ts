/** Calendar math on YYYY-MM-DD strings. Pure UTC arithmetic, so time zones and DST never shift a day. */
const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const utc = (y: number, m: number, d: number) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); t.setUTCHours(0, 0, 0, 0); return t; };

export function parseISO(s: string | null | undefined): { y: number; m: number; d: number } | null {
  const g = s ? RE.exec(s) : null;
  if (!g) return null;
  const y = +g[1]!, m = +g[2]!, d = +g[3]!;
  const t = utc(y, m, d);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? { y, m, d } : null;
}

export const isISO = (s: string | null | undefined): s is string => parseISO(s) !== null;

export const fmtISO = (t: Date): string => `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;

export function addDays(s: string, n: number): string {
  const p = parseISO(s)!;
  const t = utc(p.y, p.m, p.d);
  t.setUTCDate(t.getUTCDate() + n);
  return fmtISO(t);
}

/** Moves by whole months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: string, n: number): string {
  const p = parseISO(s)!;
  const first = utc(p.y, p.m + n, 1);
  const last = new Date(first); last.setUTCMonth(last.getUTCMonth() + 1, 0);
  first.setUTCDate(Math.min(p.d, last.getUTCDate()));
  return fmtISO(first);
}

/** 0 = Monday ... 6 = Sunday. */
export function weekday(s: string): number {
  const p = parseISO(s)!;
  return (utc(p.y, p.m, p.d).getUTCDay() + 6) % 7;
}

/** Six weeks of days covering the month of `s`, starting on a Monday. */
export function monthGrid(s: string): string[][] {
  const p = parseISO(s)!;
  const first = fmtISO(utc(p.y, p.m, 1));
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)));
}

export function todayISO(now: Date = new Date()): string {
  return fmtISO(utc(now.getFullYear(), now.getMonth() + 1, now.getDate()));
}

export const clampISO = (s: string, min?: string, max?: string): string => (min && s < min ? min : max && s > max ? max : s);

export function monthLabel(s: string): string {
  const p = parseISO(s)!;
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utc(p.y, p.m, 1));
}

export function longLabel(s: string): string {
  const p = parseISO(s)!;
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utc(p.y, p.m, p.d));
}
