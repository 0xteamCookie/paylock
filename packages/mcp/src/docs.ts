// Case document access for the MCP tools: path safety, text pages, statement parsing, source text for the gate.
import fs from 'node:fs';
import path from 'node:path';
import type { CaseInput } from '../../core/src/types.js';
import { extractPdfText, parseDate, parseMoney } from './deps.js';
import { ToolFail } from './util.js';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.tif', '.tiff', '.gif', '.bmp']);

// Answer keys and eval files live beside the case inputs; no tool may serve them.
const DENIED_NAME = /^(expected|answer|answers|oracle)([._-].*)?$/i;

export function isDeniedCaseFile(file: string): boolean {
  return file.split(/[\\/]+/).some((seg) => DENIED_NAME.test(seg));
}

export function resolveCaseFile(caseDir: string, file: string): string {
  const notFound = () => new ToolFail(`File "${file}" does not exist in the case.`, 'Use a path from list_documents.');
  if (isDeniedCaseFile(file)) throw notFound();
  const abs = path.resolve(caseDir, file);
  const root = path.resolve(caseDir) + path.sep;
  if (!abs.startsWith(root)) throw new ToolFail(`"${file}" is outside the case folder.`, 'Use a path from list_documents.');
  if (!fs.existsSync(abs)) throw notFound();
  const real = fs.realpathSync(abs);
  if (!real.startsWith(fs.realpathSync(caseDir) + path.sep) || isDeniedCaseFile(path.relative(caseDir, real))) throw notFound();
  return abs;
}

export function rel(p: string): string { return p.replace(/\\/g, '/'); }

export type DocText =
  | { kind: 'text'; pages: string[]; hasTextLayer: boolean; abs: string }
  | { kind: 'vision'; abs: string; pages: number };

const pdfCache = new Map<string, { pages: string[]; hasTextLayer: boolean }>();

export async function readDocText(caseDir: string, file: string): Promise<DocText> {
  const abs = resolveCaseFile(caseDir, file);
  const ext = path.extname(abs).toLowerCase();
  if (IMAGE_EXT.has(ext)) return { kind: 'vision', abs, pages: 1 };
  if (ext === '.pdf') {
    const mtime = fs.statSync(abs).mtimeMs;
    const key = `${abs}|${mtime}`;
    let r = pdfCache.get(key);
    if (!r) { r = await extractPdfText(abs); pdfCache.set(key, r); }
    if (!r.hasTextLayer) return { kind: 'vision', abs, pages: Math.max(r.pages.length, 1) };
    return { kind: 'text', pages: r.pages, hasTextLayer: true, abs };
  }
  const text = fs.readFileSync(abs, 'utf8');
  return { kind: 'text', pages: [text], hasTextLayer: true, abs };
}

/** Text a finding may quote: mail by id or path (subject plus body), or any text document in the case. */
export function makeSourceText(input: CaseInput): (file: string) => Promise<string | undefined> {
  return async (file: string) => {
    const f = rel(file);
    const base = path.posix.basename(f);
    const msg = input.inbox.find((m) => m.id === f || m.id === base || rel(m.source.file) === f || path.posix.basename(rel(m.source.file)) === base);
    if (msg) return `${msg.subject}\n${msg.text}`;
    try {
      const d = await readDocText(input.caseDir, f);
      return d.kind === 'text' ? d.pages.join('\n') : undefined;
    } catch {
      return undefined;
    }
  };
}

// ---------- statements ----------

export interface StatementLineIn {
  // TODO: replace with core's StatementLine once exported; shape follows design E (date, doc_no, type, amount, balance).
  date: string;
  docNo: string;
  type: string;
  amount: number;
  balance?: number;
  source: { file: string; row?: number; page?: number; quote?: string };
}

function money(s: string): number | undefined {
  let t = s.trim();
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (t.startsWith('-')) { neg = true; t = t.slice(1); }
  const m = parseMoney(t.replace(/\s*(dr|cr)$/i, ''));
  if (m === undefined) return undefined;
  return neg ? -m : m;
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

// Optional statement date: a first line such as `statement_date,31-10-2026` or `# Statement date: 31-10-2026`,
// or a `statement_date` column in the header (first non-empty value). Informational only.
const META_LINE = /^\s*#?\s*statement[\s_-]*date\s*[:,=]\s*(.+?)\s*,*\s*$/i;

export function parseStatementDate(text: string): string | undefined {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const first = lines[0];
  if (!first) return undefined;
  const meta = META_LINE.exec(first);
  if (meta) return parseDate(meta[1]!.replace(/^"|"$/g, ''));
  const head = splitCsv(first).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const i = head.indexOf('statementdate');
  if (i < 0) return undefined;
  for (const l of lines.slice(1)) {
    const d = parseDate(splitCsv(l)[i] ?? '');
    if (d) return d;
  }
  return undefined;
}

export function parseStatementCsv(text: string, file: string): StatementLineIn[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 0 && META_LINE.test(lines[0]!)) lines.shift();
  if (lines.length < 2) return [];
  const head = splitCsv(lines[0]!).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const idx = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iDate = idx('date', 'docdate', 'txndate'), iNo = idx('docno', 'documentno', 'invoiceno', 'ref', 'reference');
  const iType = idx('type', 'doctype'), iAmt = idx('amount', 'amt'), iBal = idx('balance', 'runningbalance');
  if (iDate < 0 || iNo < 0 || iAmt < 0) return [];
  const out: StatementLineIn[] = [];
  lines.slice(1).forEach((l, n) => {
    const c = splitCsv(l);
    const date = parseDate(c[iDate] ?? '');
    const amount = money(c[iAmt] ?? '');
    if (!date || amount === undefined || !c[iNo]) return;
    const balance = iBal >= 0 ? money(c[iBal] ?? '') : undefined;
    out.push({ date, docNo: c[iNo]!, type: (iType >= 0 ? c[iType] : '')?.toUpperCase() || 'INV', amount, balance, source: { file, row: n + 1, quote: l.slice(0, 200) } });
  });
  return out;
}

export function parseStatementPdfLines(pages: string[], file: string): StatementLineIn[] {
  const out: StatementLineIn[] = [];
  pages.forEach((p, pi) => {
    for (const raw of p.split(/\r?\n/)) {
      const toks = raw.trim().split(/\s+/);
      const date = toks[0] ? parseDate(toks[0]) : undefined;
      if (!date || toks.length < 3) continue;
      const docNo = toks[1]!;
      const rest = toks.slice(2);
      const nums: number[] = [];
      const words: string[] = [];
      for (const t of rest) {
        const m = /[0-9]/.test(t) ? money(t) : undefined;
        if (m !== undefined) nums.push(m); else words.push(t);
      }
      if (nums.length === 0) continue;
      const type = (words.join(' ').match(/\b(INV|CN|DN|PMT|TDS|invoice|credit note|debit note|payment)\b/i)?.[1] ?? 'INV').toUpperCase();
      const T: Record<string, string> = { INVOICE: 'INV', 'CREDIT NOTE': 'CN', 'DEBIT NOTE': 'DN', PAYMENT: 'PMT' };
      const amount = nums.length >= 2 ? nums[nums.length - 2]! : nums[0]!;
      const balance = nums.length >= 2 ? nums[nums.length - 1] : undefined;
      out.push({ date, docNo, type: T[type] ?? type, amount, balance, source: { file, page: pi + 1, quote: raw.trim().slice(0, 200) } });
    }
  });
  return out;
}
