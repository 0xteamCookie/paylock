// Case generator entry points: build a world, apply hard kinds, compute the expected answer, write the files.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ExpectedCase } from '../../../packages/core/src/types.js';
import { runOracle } from '../oracle.js';
import type { OWorld } from '../oracle.js';
import { buildBase } from './base.js';
import { applyKind, isKind, KIND_TEXT } from './hard.js';
import type { Kind } from './hard.js';
import {
  buildEml, ledgerCsv, paymentRunCsv, policyYaml, renderInvoicePdf, renderLetterPdf, renderScanJpg, statementCsv, vendorsCsv,
} from './render.js';
import type { AmountStyle, GWorld } from './types.js';

export interface GenOptions {
  seed: number;
  caseId: string;
  hard?: string[];
  size?: number;
  quirks?: boolean;
  foreign?: boolean;
  style?: AmountStyle;
  heldOut?: boolean;
  description?: string;
  docs?: number;
}

export const LIMITS = { payments: 40, vendors: 15, documents: 12 };

export function buildWorld(o: GenOptions): GWorld {
  const hard = o.hard ?? [];
  for (const k of hard) if (!isKind(k)) throw new Error(`unknown hard kind "${k}"`);
  const w = buildBase({
    seed: o.seed, caseId: o.caseId, size: o.size ?? 10, quirks: o.quirks ?? false, foreign: o.foreign ?? true,
    style: o.style ?? 'plain', docs: o.docs,
  });
  w.heldOut = !!o.heldOut;
  for (const k of hard) applyKind(w, k as Kind);

  if (w.badTotal) w.payments = w.payments.filter((p) => p.currency === 'INR');
  w.payments.forEach((p, i) => (p.rowId = i + 1));
  const allInr = w.payments.every((p) => p.currency === 'INR');
  if (w.withTotalRow && allInr && w.payments.length > 0) {
    const sum = w.payments.reduce((s, p) => s + p.amount, 0);
    w.controlTotal = { amount: w.badTotal ? sum + w.rng.fork('total').int(2, 9) * 123_400 : sum, count: w.payments.length };
  }
  w.description =
    o.description ??
    (w.kinds.length === 0
      ? `Ordinary week with ${w.payments.length} payments: TDS adjustments, a UK vendor with a 15CA/CB reference and nothing to hold.`
      : `Week with ${w.payments.length} payments containing: ${w.kinds.map((k) => KIND_TEXT[k as Kind]).join('; ')}.`);
  const invoiceDocs = w.docs.length + w.statements.length;
  if (w.payments.length > LIMITS.payments || w.vendors.length > LIMITS.vendors || invoiceDocs > LIMITS.documents) {
    throw new Error(`case ${w.caseId} exceeds limits: ${w.payments.length} payments, ${w.vendors.length} vendors, ${invoiceDocs} documents`);
  }
  return w;
}

export function oracleWorld(w: GWorld): OWorld {
  return {
    policy: w.policy, vendors: w.vendors, ledger: w.ledger, payments: w.payments, docs: w.docs, emails: w.emails,
    controlTotal: w.controlTotal, inputUnclear: w.inputUnclear,
  };
}

export function expectedFor(w: GWorld): ExpectedCase {
  const r = runOracle(oracleWorld(w));
  const out: ExpectedCase = {
    caseId: w.caseId, kind: w.kinds.length === 0 ? 'normal' : 'hard', description: w.description, expected: r.expected,
  };
  if (w.heldOut) out.heldOut = true;
  if (r.expectedRunFlags.length > 0) out.expectedRunFlags = r.expectedRunFlags;
  return out;
}

/** Everything that would be written, as text, keyed by relative path (binary files are rendered separately). */
export function textFiles(w: GWorld): Record<string, string> {
  const files: Record<string, string> = {
    'payment_run.csv': paymentRunCsv(w),
    'vendors.csv': vendorsCsv(w),
    'ledger.csv': ledgerCsv(w),
    'policy.yaml': policyYaml(w),
    'expected.json': JSON.stringify(expectedFor(w), null, 2) + '\n',
  };
  for (const s of w.statements) files[s.file] = statementCsv(w, s);
  return files;
}

export async function writeCase(w: GWorld, dir: string): Promise<ExpectedCase> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const put = async (rel: string, data: string | Buffer) => {
    const p = path.join(dir, rel);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data);
  };
  const texts = textFiles(w);
  for (const [rel, data] of Object.entries(texts)) await put(rel, data);
  for (const d of w.docs) await put(d.file, d.kind === 'pdf' ? await renderInvoicePdf(d) : await renderScanJpg(d));
  for (const e of w.emails) {
    const att = e.letter ? await renderLetterPdf(w, e) : undefined;
    await put(e.file, buildEml(w, e, att));
  }
  return JSON.parse(texts['expected.json'] as string) as ExpectedCase;
}

export async function generateCase(o: GenOptions, dir: string): Promise<ExpectedCase> {
  return writeCase(buildWorld(o), dir);
}
