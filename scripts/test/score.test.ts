import { describe, expect, it } from 'vitest';
import { expandCases } from '../eval.js';
import { scoreCase } from '../lib/score.js';
import type { ExpectedCase } from '../../packages/core/src/types.js';

const exp: ExpectedCase = {
  caseId: 'x', kind: 'hard', description: '',
  expected: [
    { rowId: 1, decision: 'RELEASE', payableAmount: 10000, reasons: [] },
    { rowId: 2, decision: 'HOLD', payableAmount: 20000, reasons: ['BANK_MISMATCH'] },
    { rowId: 3, decision: 'ADJUST', payableAmount: 5000, reasons: ['AMOUNT_ADJUSTED', 'TDS_DEDUCTED'] },
    { rowId: 4, decision: 'HOLD', payableAmount: 0, reasons: ['DUPLICATE'] },
  ],
  expectedRunFlags: ['CONTROL_TOTAL_MISMATCH'],
};

describe('scoring', () => {
  it('a perfect answer', () => {
    const s = scoreCase(exp, [
      { rowId: 1, decision: 'RELEASE', payableAmount: 10050 },
      { rowId: 2, decision: 'HOLD', payableAmount: 20000, primaryReason: 'BANK_MISMATCH' },
      { rowId: 3, decision: 'ADJUST', payableAmount: 5000, primaryReason: 'TDS_DEDUCTED' },
      { rowId: 4, decision: 'HOLD', payableAmount: 0, primaryReason: 'DUPLICATE' },
    ], ['CONTROL_TOTAL_MISMATCH']);
    expect(s).toMatchObject({ correct: 4, decisionOk: 4, falseRelease: 0, falseHold: 0, amountOk: 4, reasonOk: 3, reasonDenom: 3, runFlagsOk: true });
    expect(s.falseReleaseDenom).toBe(3);
    expect(s.falseHoldDenom).toBe(2);
  });
  it('counts a released hold, an over-released adjust and a held release', () => {
    const s = scoreCase(exp, [
      { rowId: 1, decision: 'HOLD', payableAmount: 10000, primaryReason: 'BANK_MISMATCH' },
      { rowId: 2, decision: 'RELEASE', payableAmount: 20000 },
      { rowId: 3, decision: 'RELEASE', payableAmount: 9000 },
      { rowId: 4, decision: 'HOLD', payableAmount: 0, primaryReason: 'DUPLICATE' },
    ]);
    expect(s.falseRelease).toBe(2);
    expect(s.falseHold).toBe(1);
    expect(s.decisionOk).toBe(1);
  });
  it('a missing row is wrong but is not a false release', () => {
    const s = scoreCase(exp, []);
    expect(s.correct).toBe(0);
    expect(s.falseRelease).toBe(0);
  });
  it('expands a case glob', async () => {
    const all = await expandCases('cases/*');
    expect(all.length).toBeGreaterThanOrEqual(19);
    expect(await expandCases('cases/heldout-0?')).toHaveLength(4);
    expect(await expandCases('samples/clean-week')).toHaveLength(1);
  });
});
