// Small helpers shared by the MCP tools: result shaping (8 KB cap), pagination, errors, hashing.
import { createHash } from 'node:crypto';

export const MAX_RESULT_CHARS = 8000;

/** A failure the agent can read and act on. Thrown by tool logic, turned into a tool error. */
export class ToolFail extends Error {
  constructor(message: string, public hint: string) {
    super(message);
  }
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export function ok(data: unknown): ToolResult {
  let text = JSON.stringify(data);
  if (text.length > MAX_RESULT_CHARS) {
    text = JSON.stringify({
      truncated: true,
      hint: 'Result was too large and was cut. Ask for a narrower view (use cursor, a smaller page, or a specific id).',
      preview: text.slice(0, MAX_RESULT_CHARS - 300),
    });
  }
  return { content: [{ type: 'text', text }] };
}

export function fail(message: string, hint: string): ToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: message, hint }) }] };
}

export function toFail(e: unknown): ToolResult {
  if (e instanceof ToolFail) return fail(e.message, e.hint);
  const msg = e instanceof Error ? e.message : String(e);
  return fail(msg, 'Unexpected error. Check the arguments and try again; call load_case again if the run id is unknown.');
}

/** Page through items by index. Keeps the JSON of one page under `budget` characters. */
export function paginate<T>(items: T[], cursor: string | undefined, budget = 6500): { items: T[]; total: number; nextCursor?: string } {
  let start = 0;
  if (cursor !== undefined) {
    start = Number(cursor);
    if (!Number.isInteger(start) || start < 0 || start > items.length) {
      throw new ToolFail(`Bad cursor "${cursor}".`, 'Use the nextCursor value from the previous result, or omit cursor to start again.');
    }
  }
  const out: T[] = [];
  let size = 0;
  let i = start;
  for (; i < items.length; i++) {
    const s = JSON.stringify(items[i]).length + 1;
    if (out.length > 0 && size + s > budget) break;
    out.push(items[i] as T);
    size += s;
  }
  const res: { items: T[]; total: number; nextCursor?: string } = { items: out, total: items.length };
  if (i < items.length) res.nextCursor = String(i);
  return res;
}

export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = canonical((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

export function sha(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

/** Case, whitespace and quote-style insensitive form used to check that a quote is in a text. */
export function normText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function formatMinor(m: number): string {
  const neg = m < 0;
  const a = Math.abs(m);
  const whole = Math.floor(a / 100);
  const frac = String(a % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}
