// Scoring for the eval, per design K5. A row is correct when it has the same decision, the payable amount is
// within the tolerance and the actual primary reason is one of the expected reasons.
import type { DecisionKind, ExpectedCase, ReasonCode } from '../../packages/core/src/types.js';

export const AMOUNT_TOLERANCE = 100; // minor units (Rs 1)

export interface ActualDecision {
  rowId: number;
  decision: DecisionKind;
  payableAmount: number;
  primaryReason?: ReasonCode;
}

export interface RowScore {
  rowId: number;
  expected: ExpectedCase['expected'][number];
  actual?: ActualDecision;
  decisionOk: boolean;
  amountOk: boolean;
  reasonOk: boolean;
  correct: boolean;
  falseRelease: boolean;
  falseHold: boolean;
}

export interface CaseScore {
  rows: RowScore[];
  n: number;
  decisionOk: number;
  falseRelease: number;
  falseReleaseDenom: number; // rows expected HOLD or ADJUST
  falseHold: number;
  falseHoldDenom: number; // rows expected RELEASE or ADJUST
  amountOk: number;
  reasonOk: number;
  reasonDenom: number; // rows with at least one expected reason
  correct: number;
  runFlagsOk?: boolean;
}

/** Money that would leave the account for this decision. */
export const moneyOut = (d: { decision: DecisionKind; payableAmount: number }) => (d.decision === 'HOLD' ? 0 : d.payableAmount);

export function scoreCase(exp: ExpectedCase, actual: ActualDecision[], runFlags?: ReasonCode[]): CaseScore {
  const byRow = new Map(actual.map((a) => [a.rowId, a]));
  const rows: RowScore[] = exp.expected.map((e) => {
    const a = byRow.get(e.rowId);
    const decisionOk = !!a && a.decision === e.decision;
    const amountOk = !!a && Math.abs(a.payableAmount - e.payableAmount) <= AMOUNT_TOLERANCE;
    const reasonOk = !!a && (a.primaryReason ? e.reasons.includes(a.primaryReason) : e.decision === 'RELEASE' || e.reasons.length === 0);
    const falseRelease =
      !!a && (e.decision === 'HOLD' || e.decision === 'ADJUST') && moneyOut(a) > moneyOut(e) + AMOUNT_TOLERANCE;
    const falseHold = !!a && (e.decision === 'RELEASE' || e.decision === 'ADJUST') && a.decision === 'HOLD';
    return { rowId: e.rowId, expected: e, actual: a, decisionOk, amountOk, reasonOk, correct: decisionOk && amountOk && reasonOk, falseRelease, falseHold };
  });
  const s: CaseScore = {
    rows, n: rows.length, decisionOk: 0, falseRelease: 0, falseReleaseDenom: 0, falseHold: 0, falseHoldDenom: 0, amountOk: 0, reasonOk: 0, reasonDenom: 0, correct: 0,
  };
  for (const r of rows) {
    if (r.decisionOk) s.decisionOk++;
    if (r.amountOk) s.amountOk++;
    if (r.correct) s.correct++;
    if (r.expected.decision !== 'RELEASE') s.falseReleaseDenom++;
    if (r.falseRelease) s.falseRelease++;
    if (r.expected.decision !== 'HOLD') s.falseHoldDenom++;
    if (r.falseHold) s.falseHold++;
    if (r.expected.reasons.length > 0) {
      s.reasonDenom++;
      if (r.reasonOk) s.reasonOk++;
    }
  }
  if (runFlags !== undefined && exp.expectedRunFlags !== undefined) {
    s.runFlagsOk = exp.expectedRunFlags.every((f) => runFlags.includes(f));
  }
  return s;
}

export interface Totals {
  cases: number;
  rows: number;
  decisionOk: number;
  falseRelease: number;
  falseReleaseDenom: number;
  falseHold: number;
  falseHoldDenom: number;
  amountOk: number;
  reasonOk: number;
  reasonDenom: number;
  correct: number;
  cost: number;
  seconds: number;
}

export function sumScores(list: { score: CaseScore; cost?: number; seconds?: number }[]): Totals {
  const t: Totals = {
    cases: list.length, rows: 0, decisionOk: 0, falseRelease: 0, falseReleaseDenom: 0, falseHold: 0, falseHoldDenom: 0, amountOk: 0, reasonOk: 0,
    reasonDenom: 0, correct: 0, cost: 0, seconds: 0,
  };
  for (const { score: s, cost, seconds } of list) {
    t.rows += s.n;
    t.decisionOk += s.decisionOk;
    t.falseRelease += s.falseRelease;
    t.falseReleaseDenom += s.falseReleaseDenom;
    t.falseHold += s.falseHold;
    t.falseHoldDenom += s.falseHoldDenom;
    t.amountOk += s.amountOk;
    t.reasonOk += s.reasonOk;
    t.reasonDenom += s.reasonDenom;
    t.correct += s.correct;
    t.cost += cost ?? 0;
    t.seconds += seconds ?? 0;
  }
  return t;
}
