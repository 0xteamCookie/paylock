import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildPlan, loadConfigText, loadCostHistory, repeatAgreement, runWithBudget, selectCases } from '../lib/evalPlan.js';

async function makeRepo(): Promise<string> {
  const base = await mkdtemp(path.join(os.tmpdir(), 'evalplan-'));
  for (const rel of ['cases/case-01', 'cases/case-02', 'cases/heldout-01', 'samples/clean-week', 'cases/no-expected']) {
    await mkdir(path.join(base, rel), { recursive: true });
    if (!rel.endsWith('no-expected')) await writeFile(path.join(base, rel, 'expected.json'), '{}');
  }
  return base;
}

const config = loadConfigText(
  JSON.stringify({ suites: { smoke: ['samples/clean-week'], hard: ['case-01', 'heldout-01'], full: ['cases/*'], heldout: ['cases/heldout-*'] } }),
);

describe('selection', () => {
  it('resolves suites, names, globs and paths without duplicates', async () => {
    const base = await makeRepo();
    const names = async (o: { suite?: string; cases?: string }) => (await selectCases({ ...o, config, base })).map((d) => path.relative(base, d).replace(/\\/g, '/'));
    expect(await names({ suite: 'smoke' })).toEqual(['samples/clean-week']);
    expect(await names({ suite: 'hard' })).toEqual(['cases/case-01', 'cases/heldout-01']);
    expect(await names({ suite: 'full' })).toEqual(['cases/case-01', 'cases/case-02', 'cases/heldout-01']);
    expect(await names({ suite: 'heldout' })).toEqual(['cases/heldout-01']);
    expect(await names({ cases: 'case-02, clean-week, case-0?' })).toEqual(['cases/case-02', 'samples/clean-week', 'cases/case-01']);
    expect(await names({})).toHaveLength(3);
  });

  it('rejects unknown suites, empty matches and both options together', async () => {
    const base = await makeRepo();
    await expect(selectCases({ suite: 'nope', config, base })).rejects.toThrow(/unknown suite "nope".*smoke/);
    await expect(selectCases({ cases: 'case-99', config, base })).rejects.toThrow(/no case matches/);
    await expect(selectCases({ cases: 'no-expected', config, base })).rejects.toThrow(/no case matches/);
    await expect(selectCases({ suite: 'smoke', cases: 'case-01', config, base })).rejects.toThrow(/not both/);
  });
});

describe('repeat agreement', () => {
  it('counts the modal decision per row', () => {
    const r = repeatAgreement([
      [{ rowId: 1, decision: 'HOLD' }, { rowId: 2, decision: 'RELEASE' }],
      [{ rowId: 1, decision: 'HOLD' }, { rowId: 2, decision: 'HOLD' }],
      [{ rowId: 1, decision: 'HOLD' }, { rowId: 2, decision: 'RELEASE' }],
    ]);
    expect(r.rows[0]).toMatchObject({ rowId: 1, modal: 'HOLD', agree: 3, runs: 3, agreement: 1 });
    expect(r.rows[1]).toMatchObject({ rowId: 2, modal: 'RELEASE', agree: 2, runs: 3 });
    expect(r.rows[1]?.agreement).toBeCloseTo(2 / 3);
    expect(r.unanimous).toBe(1);
    expect(r.total).toBe(2);
  });

  it('treats a missing row as MISSING and one run as fully agreeing', () => {
    const r = repeatAgreement([[{ rowId: 1, decision: 'ADJUST' }], []]);
    expect(r.rows[0]?.decisions).toEqual(['ADJUST', 'MISSING']);
    expect(r.rows[0]?.agree).toBe(1);
    expect(repeatAgreement([[{ rowId: 1, decision: 'HOLD' }]]).unanimous).toBe(1);
  });
});

describe('cost estimate', () => {
  it('uses the newest recorded agent cost per case and falls back to 0.65', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'evalhist-'));
    const w = (f: string, o: unknown) => writeFile(path.join(dir, f), JSON.stringify(o));
    await w('2026-01-01.json', { mode: 'agent', cases: [{ caseId: 'case-01', cost: 0.5 }, { caseId: 'case-02', cost: 0.7 }] });
    await w('2026-02-01.json', { mode: 'agent', cases: [{ caseId: 'case-01', cost: 0.62 }] });
    await w('2026-03-01.json', { mode: 'rules', cases: [{ caseId: 'case-02', cost: 9 }] });
    const plan = buildPlan(['case-01', 'case-02', 'case-03'], 2, await loadCostHistory(dir));
    expect(plan.lines.map((l) => [l.each, l.known])).toEqual([[0.62, true], [0.7, true], [0.65, false]]);
    expect(plan.runs).toBe(6);
    expect(plan.total).toBeCloseTo(2 * (0.62 + 0.7 + 0.65));
    expect((await loadCostHistory(path.join(dir, 'missing'))).byCase.size).toBe(0);
  });
});

describe('budget stop', () => {
  const cases = ['a', 'b', 'c', 'd'].map((caseId) => ({ caseId, dir: `/x/${caseId}` }));

  it('stops starting runs once spent plus the estimate would pass the limit, and never calls the runner again', async () => {
    const run = vi.fn(async () => ({ result: 'ok', cost: 0.6 }));
    const out = await runWithBudget({ cases, repeat: 1, maxCost: 1.5, estimate: () => 0.65, run });
    expect(run).toHaveBeenCalledTimes(2);
    expect(out.done.map((d) => d.caseId)).toEqual(['a', 'b']);
    expect(out.skipped).toEqual([{ caseId: 'c', repeat: 1 }, { caseId: 'd', repeat: 1 }]);
    expect(out.spent).toBeCloseTo(1.2);
  });

  it('finishes the run in flight even when it overshoots', async () => {
    const run = vi.fn(async () => ({ result: 'ok', cost: 2 }));
    const out = await runWithBudget({ cases, repeat: 1, maxCost: 1, estimate: () => 0.5, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(out.spent).toBe(2);
    expect(out.skipped).toHaveLength(3);
  });

  it('runs everything with no limit, repeats case by case, and counts the estimate when no cost is reported', async () => {
    const order: string[] = [];
    const out = await runWithBudget({
      cases: cases.slice(0, 2), repeat: 2, estimate: () => 0.65,
      run: async (c, rep) => { order.push(`${c.caseId}${rep}`); return { result: null }; },
    });
    expect(order).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(out.spent).toBeCloseTo(2.6);
    expect(out.done[0]?.cost).toBeUndefined();
    expect(out.skipped).toEqual([]);
  });
});
