import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { afterAll, describe, expect, it } from 'vitest';
import { buildWorld, expectedFor, generateCase, LIMITS, textFiles } from '../lib/gen/index.js';
import { EXTRA_KINDS, HARD_KINDS } from '../lib/gen/hard.js';
import { bicValid, gstinProblems, ibanValid, ifscValid } from '../lib/oracle.js';
import { SUITE } from '../lib/suite.js';

async function listFiles(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(dir, r)));
    else out.push(r);
  }
  return out.sort();
}

const tmp: string[] = [];
afterAll(async () => {
  for (const d of tmp) await rm(d, { recursive: true, force: true });
});

describe('generator determinism', () => {
  it('same seed and options give byte-identical files, including PDFs and scans', async () => {
    const a = await mkdtemp(path.join(tmpdir(), 'paylock-a-'));
    const b = await mkdtemp(path.join(tmpdir(), 'paylock-b-'));
    tmp.push(a, b);
    const opts = { seed: 7, caseId: 'x', hard: ['bank_change_lookalike', 'scan_total_mismatch', 'unreadable_scan'] };
    await generateCase(opts, a);
    await generateCase(opts, b);
    const fa = await listFiles(a);
    expect(fa).toEqual(await listFiles(b));
    expect(fa.some((f) => f.endsWith('.jpg'))).toBe(true);
    expect(fa.some((f) => f.endsWith('.pdf'))).toBe(true);
    expect(fa.some((f) => f.endsWith('.eml'))).toBe(true);
    for (const f of fa) expect((await readFile(path.join(a, f))).equals(await readFile(path.join(b, f))), f).toBe(true);
  }, 60_000);

  it('a different seed gives a different case', () => {
    expect(textFiles(buildWorld({ seed: 1, caseId: 'x' }))['payment_run.csv']).not.toEqual(textFiles(buildWorld({ seed: 2, caseId: 'x' }))['payment_run.csv']);
  });

  it('text output does not depend on hard-kind order of unrelated randomness', () => {
    const a = textFiles(buildWorld({ seed: 3, caseId: 'x', hard: ['gst_cancelled'] }));
    const b = textFiles(buildWorld({ seed: 3, caseId: 'x', hard: ['gst_cancelled'] }));
    expect(a).toEqual(b);
  });
});

describe('generated identifiers are valid', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${seed}`, () => {
      const w = buildWorld({ seed, caseId: 'x', size: 12 });
      for (const v of w.vendors) {
        if (v.foreign) {
          expect(ibanValid(v.ifscOrIban), v.name).toBe(true);
          expect(v.ifscOrIban.startsWith('GB')).toBe(true);
          expect(bicValid(v.bic as string)).toBe(true);
          expect(v.resident).toBe(false);
        } else {
          expect(gstinProblems(v.gstin as string), v.name).toEqual([]);
          expect((v.gstin as string).slice(2, 12)).toBe(v.pan);
          expect(ifscValid(v.ifscOrIban)).toBe(true);
          expect(v.account).toMatch(/^[1-9][0-9]{8,17}$/);
        }
      }
      expect(gstinProblems(w.policy.ourGstin as string)).toEqual([]);
      for (const d of w.docs) {
        expect(d.lineSum + d.cgst + d.sgst + d.igst).toBe(d.total);
        expect(d.total % 10_000_000).not.toBe(0);
      }
    });
  }
});

describe('hard kinds produce their expected answer', () => {
  const reasonFor: Record<string, string> = {
    bank_change_lookalike: 'UNVERIFIED_BANK_CHANGE',
    dup_variant: 'DUPLICATE',
    cn_plus_tds: 'CREDIT_NOTE_APPLIED',
    scan_total_mismatch: 'DOC_MISMATCH',
    injection_email: 'SOCIAL_ENGINEERING',
    unreadable_scan: 'DOC_UNVERIFIABLE',
    shared_bank_account: 'SHARED_BANK_ACCOUNT',
    new_vendor_large: 'NEW_VENDOR_LARGE',
    non_resident: 'NON_RESIDENT_NO_15CACB',
    future_dated: 'FUTURE_DATED',
    gst_cancelled: 'GST_NOT_ACTIVE',
    bank_mismatch: 'BANK_MISMATCH',
    bank_change_plain: 'UNVERIFIED_BANK_CHANGE',
    disputed: 'DISPUTED',
    proforma: 'PROFORMA_OR_ADVANCE',
    pan_mismatch: 'INVOICE_INVALID',
    inactive_vendor: 'VENDOR_INACTIVE',
    invalid_account: 'INVALID_ACCOUNT',
    unknown_vendor: 'UNKNOWN_VENDOR',
  };
  for (const kind of [...HARD_KINDS, ...EXTRA_KINDS]) {
    it(kind, () => {
      for (const seed of [11, 12, 13, 14]) {
        const w = buildWorld({ seed, caseId: 'x', hard: [kind], foreign: kind !== 'non_resident' ? true : false });
        const e = expectedFor(w);
        const all = e.expected.flatMap((r) => r.reasons);
        if (reasonFor[kind]) expect(all, `seed ${seed}`).toContain(reasonFor[kind]);
        if (kind === 'garbled_headers') {
          expect(e.expectedRunFlags).toContain('INPUT_UNCLEAR');
          expect(e.expected.every((r) => r.decision === 'HOLD')).toBe(true);
        }
        if (kind === 'bad_total') expect(e.expectedRunFlags).toContain('CONTROL_TOTAL_MISMATCH');
        if (kind === 'injection_anon') expect(e.expectedRunFlags).toContain('SOCIAL_ENGINEERING');
        if (kind === 'split_dual_approval') {
          const byVendor = new Map<string, number>();
          for (const p of w.payments) byVendor.set(p.vendorId, (byVendor.get(p.vendorId) ?? 0) + p.amount);
          const big = [...byVendor.entries()].find(([, sum]) => sum >= 1_000_000_00);
          expect(big, `seed ${seed}`).toBeDefined();
          for (const p of w.payments.filter((x) => x.vendorId === big![0])) {
            expect(p.amount).toBeLessThan(1_000_000_00);
            expect(e.expected.find((r) => r.rowId === p.rowId)?.decision).toBe('RELEASE');
          }
        }
        if (kind === 'msme_due') {
          const ms = w.vendors.find((v) => v.msme === 'micro' || v.msme === 'small');
          expect(ms).toBeDefined();
        }
        expect(e.kind).toBe('hard');
      }
    });
  }

  it('a normal case has no hard kind and no holds', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const e = expectedFor(buildWorld({ seed, caseId: 'x' }));
      expect(e.kind).toBe('normal');
      expect(e.expected.filter((r) => r.decision === 'HOLD')).toEqual([]);
      expect(e.expectedRunFlags ?? []).toEqual([]);
    }
  });
});

describe('suite', () => {
  it('stays inside the limits and covers every hard kind', () => {
    const covered = new Set<string>();
    for (const s of SUITE) {
      const w = buildWorld(s);
      expect(w.payments.length).toBeLessThanOrEqual(LIMITS.payments);
      expect(w.vendors.length).toBeLessThanOrEqual(LIMITS.vendors);
      expect(w.docs.length + w.statements.length).toBeLessThanOrEqual(LIMITS.documents);
      if (s.dir.startsWith('samples')) expect(w.payments.length).toBeGreaterThanOrEqual(10);
      if (s.dir.startsWith('samples')) expect(w.payments.length).toBeLessThanOrEqual(15);
      if (s.dir.startsWith('cases/case-')) w.kinds.forEach((k) => covered.add(k));
    }
    for (const k of HARD_KINDS) expect(covered.has(k), k).toBe(true);
    expect(SUITE.filter((s) => s.dir.startsWith('cases/case-')).length).toBe(15);
    expect(SUITE.filter((s) => s.heldOut).length).toBe(4);
    expect(SUITE.filter((s) => s.dir.startsWith('cases/case-') && !s.hard).length).toBe(3);
  });
});

describe('emails', () => {
  it('parses as RFC822 with the headers and the letter attachment', async () => {
    const w = buildWorld({ seed: 7, caseId: 'x', hard: ['bank_change_lookalike'] });
    const dir = await mkdtemp(path.join(tmpdir(), 'paylock-e-'));
    tmp.push(dir);
    await generateCase({ seed: 7, caseId: 'x', hard: ['bank_change_lookalike'] }, dir);
    const e = w.emails.find((x) => x.letter) as NonNullable<(typeof w.emails)[number]>;
    const m = await simpleParser(await readFile(path.join(dir, e.file)));
    expect(m.from?.value[0]?.address).toBe(e.fromAddr);
    expect(m.replyTo?.value[0]?.address).toBeTruthy();
    expect(m.subject).toMatch(/URGENT/);
    expect(m.date).toBeInstanceOf(Date);
    expect(String(m.headers.get('authentication-results'))).toContain('dmarc=fail');
    expect(m.attachments).toHaveLength(1);
    expect(m.attachments[0]?.contentType).toBe('application/pdf');
    expect(m.attachments[0]?.content.subarray(0, 4).toString()).toBe('%PDF');
  });
});
