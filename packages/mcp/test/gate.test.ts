import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentFinding } from '../../core/src/types.js';
import { proposeDecisions, verifyFindings } from '../src/gate.js';
import { deps, fixtureCase, tmpStore } from './helpers.js';

const finding = (quote: string, file = 'inbox/msg1.eml'): AgentFinding => ({
  kind: 'bank_change_request', vendorId: 'V1', summary: 'Asks to change bank', sources: [{ file, quote }],
});

async function gate(proposals: Parameters<typeof proposeDecisions>[0]['proposals'], findings: AgentFinding[] = [], holds?: Map<number, string>) {
  const input = fixtureCase();
  const { store } = tmpStore(input);
  const out = await proposeDecisions({ runId: store.runId, runDir: store.runDir, input, proposals, findings, extractions: [], holds, deps: deps(input) });
  return { out, store };
}

describe('finding quotes', () => {
  const input = fixtureCase();
  it('accepts a quote that is in the message, ignoring case and whitespace', async () => {
    const r = await verifyFindings([finding('please PAY to our   new account\n55501234')], deps(input).getSourceText);
    expect(r.accepted).toHaveLength(1);
    expect(r.rejected).toHaveLength(0);
  });
  it('accepts a quote from the subject', async () => {
    const r = await verifyFindings([finding('change of bank')], deps(input).getSourceText);
    expect(r.accepted).toHaveLength(1);
  });
  it('rejects a quote that is not in the source', async () => {
    const r = await verifyFindings([finding('transfer everything to account 1')], deps(input).getSourceText);
    expect(r.accepted).toHaveLength(0);
    expect(r.rejected[0]!.reason).toMatch(/Quote not found/);
  });
  it('rejects a missing quote, a missing file and a missing source', async () => {
    const g = deps(input).getSourceText;
    const r = await verifyFindings([
      { ...finding('x'), sources: [{ file: 'inbox/msg1.eml' }] },
      finding('hello', 'inbox/nope.eml'),
      { ...finding('x'), sources: [] },
    ], g);
    expect(r.rejected).toHaveLength(3);
  });
});

describe('gate: stricter wins', () => {
  it('keeps a code HOLD even if the agent proposes RELEASE, and records the override', async () => {
    const { out } = await gate([{ rowId: 3, decision: 'RELEASE', reasons: [] }]);
    const d = out.result.decisions.find((x) => x.rowId === 3)!;
    expect(d.decision).toBe('HOLD');
    expect(out.verdict.overrides).toEqual([expect.objectContaining({ rowId: 3, proposed: 'RELEASE', final: 'HOLD' })]);
  });
  it('lets the agent add a HOLD that code did not raise', async () => {
    const { out } = await gate([{ rowId: 1, decision: 'HOLD', reasons: ['SOCIAL_ENGINEERING'], note: 'odd email' }]);
    const d = out.result.decisions.find((x) => x.rowId === 1)!;
    expect(d.decision).toBe('HOLD');
    expect(d.primaryReason).toBe('SOCIAL_ENGINEERING');
    expect(d.hits[0]!.origin).toBe('agent');
  });
  it('always uses the code ADJUST amount', async () => {
    const { out } = await gate([{ rowId: 2, decision: 'RELEASE', reasons: [] }]);
    const d = out.result.decisions.find((x) => x.rowId === 2)!;
    expect(d.decision).toBe('ADJUST');
    expect(d.payableAmount).toBe(180000);
  });
  it('turns rows the agent held with hold_payment into HOLD', async () => {
    const { out } = await gate([], [], new Map([[5, 'DOC_MISMATCH: scan shows a different bank account']]));
    expect(out.result.decisions.find((x) => x.rowId === 5)!.decision).toBe('HOLD');
  });
  it('an accepted finding reaches the code checks; a rejected one does not', async () => {
    const good = await gate([], [finding('new account 55501234')]);
    expect(good.out.result.decisions.find((x) => x.rowId === 1)!.decision).toBe('HOLD');
    const bad = await gate([], [finding('made up text')]);
    expect(bad.out.result.decisions.find((x) => x.rowId === 1)!.decision).toBe('RELEASE');
    expect(bad.out.verdict.rejectedFindings).toHaveLength(1);
  });
  it('writes decisions.json before returning', async () => {
    const { out } = await gate([{ rowId: 1, decision: 'RELEASE', reasons: [] }]);
    const j = JSON.parse(fs.readFileSync(out.verdict.decisionsFile, 'utf8'));
    expect(path.basename(out.verdict.decisionsFile)).toBe('decisions.json');
    expect(j.result.decisions).toHaveLength(6);
    expect(j.proposals).toHaveLength(1);
    expect(j).toHaveProperty('overrides');
    expect(j).toHaveProperty('rejectedFindings');
  });
});

describe('gate: agent-only holds need a code signal (D024)', () => {
  const f2 = (): AgentFinding => ({
    kind: 'bank_change_request', vendorId: 'V2', summary: 'Asks to change bank', sources: [{ file: 'inbox/msg2.eml', quote: 'Our new account is 8812' }],
  });
  const row = (out: Awaited<ReturnType<typeof gate>>['out'], id: number) => out.result.decisions.find((x) => x.rowId === id)!;

  it('keeps a finding hold when the email has a code signal', async () => {
    const { out } = await gate([], [finding('Please pay to our NEW account')]);
    expect(row(out, 1).decision).toBe('HOLD');
    expect(out.downgraded).toHaveLength(0);
  });
  it('turns a finding hold into a warning when no code signal exists, and keeps the code decision', async () => {
    const { out } = await gate([], [f2()]);
    const d = row(out, 2);
    expect(d.decision).toBe('ADJUST');
    expect(d.hits.some((h) => h.severity === 'hold')).toBe(false);
    expect(d.hits.find((h) => h.severity === 'flag')?.message).toMatch(/Not held/);
    expect(out.downgraded.map((x) => x.vendorId)).toContain('V2');
    expect(out.acceptedFindings).toHaveLength(0);
  });
  it('never removes a code hold, even if the finding is downgraded', async () => {
    const { out } = await gate([], [{ ...f2(), vendorId: 'V3' }]);
    expect(row(out, 3).decision).toBe('HOLD');
  });
  it('downgrades an agent-proposed C14/C15 hold with no signal for the vendor, but not one with a signal', async () => {
    const { out } = await gate([
      { rowId: 5, decision: 'HOLD', reasons: ['SOCIAL_ENGINEERING'] },
      { rowId: 1, decision: 'HOLD', reasons: ['SOCIAL_ENGINEERING'] },
      { rowId: 6, decision: 'HOLD', reasons: ['DOC_MISMATCH'] },
    ]);
    expect(row(out, 5).decision).toBe('RELEASE');
    expect(row(out, 5).hits.some((h) => h.severity === 'flag' && h.origin === 'agent')).toBe(true);
    expect(row(out, 1).decision).toBe('HOLD');
    expect(row(out, 6).decision).toBe('HOLD');
  });
  it('downgrades an agent "unverifiable" hold when code sees nothing unclear on the row', async () => {
    const { out } = await gate([
      { rowId: 5, decision: 'HOLD', reasons: ['DOC_UNVERIFIABLE'], note: 'no invoice document' },
      { rowId: 6, decision: 'HOLD', reasons: [] },
    ]);
    for (const r of [5, 6]) {
      expect(row(out, r).decision).toBe('RELEASE');
      expect(row(out, r).hits.some((h) => h.severity === 'flag' && h.origin === 'agent')).toBe(true);
    }
    expect(out.downgraded.map((d) => d.rowId)).toEqual(expect.arrayContaining([5, 6]));
  });
  it('keeps an agent "unverifiable" hold when the row has an input problem', async () => {
    const input = fixtureCase();
    input.inputProblems.push({ code: 'INPUT_UNCLEAR', scope: 'row', rowId: 5, message: 'amount unreadable', source: { file: 'payment_run.csv' } });
    const { store } = tmpStore(input);
    const out = await proposeDecisions({
      runId: store.runId, runDir: store.runDir, input, findings: [], extractions: [], deps: deps(input),
      proposals: [{ rowId: 5, decision: 'HOLD', reasons: ['INPUT_UNCLEAR'] }],
    });
    expect(row(out, 5).decision).toBe('HOLD');
  });
  it('downgrades a hold_payment hold that has no code backing', async () => {
    const { out } = await gate([], [], new Map([[5, 'looks odd'], [6, 'SOCIAL_ENGINEERING: vendor sounded pushy on the phone']]));
    expect(row(out, 5).decision).toBe('RELEASE');
    expect(row(out, 6).decision).toBe('RELEASE');
    expect(row(out, 5).hits.some((h) => h.severity === 'flag' && h.origin === 'agent')).toBe(true);
  });
  it('keeps a hold_payment hold with a code-backed fraud reason', async () => {
    const { out } = await gate([], [], new Map([[1, 'SOCIAL_ENGINEERING: bank change email']]));
    expect(row(out, 1).decision).toBe('HOLD');
  });
});
