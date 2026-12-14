// The fixed list of sample weeks and eval cases, with the seed and hard kinds behind each one.
import type { GenOptions } from './gen/index.js';

export interface SuiteEntry extends GenOptions {
  dir: string; // relative to the repo root
}

const normal = (n: number, extra: Partial<GenOptions> = {}): SuiteEntry => ({
  dir: `cases/case-${String(n).padStart(2, '0')}`, caseId: `case-${String(n).padStart(2, '0')}`, seed: 100 + n, size: 10, ...extra,
});
const hard = (n: number, kinds: string[], extra: Partial<GenOptions> = {}): SuiteEntry => ({
  dir: `cases/case-${String(n).padStart(2, '0')}`, caseId: `case-${String(n).padStart(2, '0')}`, seed: 100 + n, size: 9, docs: 3, hard: kinds, ...extra,
});
const held = (n: number, kinds: string[], extra: Partial<GenOptions> = {}): SuiteEntry => ({
  dir: `cases/heldout-${String(n).padStart(2, '0')}`, caseId: `heldout-${String(n).padStart(2, '0')}`, seed: 200 + n, size: 9, docs: 3, hard: kinds,
  heldOut: true, ...extra,
});

export const SUITE: SuiteEntry[] = [
  { dir: 'samples/clean-week', caseId: 'clean-week', seed: 11, size: 12, docs: 4 },
  {
    dir: 'samples/messy-week', caseId: 'messy-week', seed: 12, size: 8, docs: 3, quirks: true, style: 'indian',
    hard: ['dup_variant', 'cn_plus_tds', 'disputed', 'msme_due', 'proforma', 'bad_total'],
  },
  {
    dir: 'samples/fraud-week', caseId: 'fraud-week', seed: 13, size: 11, docs: 3,
    hard: ['bank_change_lookalike', 'injection_email', 'shared_bank_account', 'new_vendor_large', 'gst_cancelled', 'bank_mismatch'],
  },
  normal(1),
  normal(2, { size: 12, quirks: true }),
  normal(3, { size: 11, style: 'indian', docs: 5 }),
  hard(4, ['bank_change_lookalike']),
  hard(5, ['dup_variant']),
  hard(6, ['cn_plus_tds']),
  hard(7, ['scan_total_mismatch', 'msme_due']),
  hard(8, ['split_dual_approval', 'gst_cancelled']),
  hard(9, ['injection_email']),
  hard(10, ['garbled_headers']),
  hard(11, ['unreadable_scan', 'future_dated']),
  hard(12, ['shared_bank_account']),
  hard(13, ['new_vendor_large', 'non_resident'], { foreign: false }),
  hard(14, ['bank_change_lookalike', 'dup_variant', 'unknown_vendor', 'proforma'], { quirks: true }),
  hard(15, ['cn_plus_tds', 'injection_anon', 'disputed', 'invalid_account', 'bad_total'], { style: 'intl' }),
  held(1, ['bank_change_plain', 'scan_total_mismatch', 'gst_cancelled']),
  held(2, ['injection_email', 'shared_bank_account', 'split_dual_approval']),
  held(3, ['cn_plus_tds', 'unreadable_scan', 'non_resident'], { foreign: false }),
  held(4, ['new_vendor_large', 'dup_variant', 'pan_mismatch', 'msme_due', 'inactive_vendor']),
];
