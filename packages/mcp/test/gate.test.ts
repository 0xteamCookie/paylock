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
    const { out } = await gate([], [], new Map([[5, 'phone call pending']]));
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
