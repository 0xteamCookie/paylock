// Eval harness: npm run eval [-- --mode rules|agent] [--suite smoke|hard|full|heldout | --cases a,b,"cases/*"] [--repeat N]
//   [--model <gateway model id>] [--max-cost <usd>] [--dry-run] [--no-start-services]. Suites live in eval.config.json.
//   rules: the rules-only baseline. loadCase + runChecks from @paylock/core, no agent findings, and only
//          extractions that come from a PDF text layer (scans and photos are not read).
//   agent: runCase from @paylock/agent with evalAutoApprove, then reads .runs/<runId>/decisions.json.
// Services: by default the MCP server (and TrueForge in agent mode) are started when not already running and
// stopped afterwards. Pass --no-start-services to use only what you started yourself.
// Core, docs and agent are built by other people, so they are imported by name at run time.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ExpectedCase, ReasonCode } from '../packages/core/src/types.js';
import { startServices } from './lib/services.js';
import { scoreCase, sumScores } from './lib/score.js';
import {
  buildPlan, estimateCase, expandCases as expandPattern, FALLBACK_COST_USD, loadConfigText, loadCostHistory, repeatAgreement, runWithBudget, selectCases,
} from './lib/evalPlan.js';
import type { ActualDecision, CaseScore, Totals } from './lib/score.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = (name: string): Promise<Any> => import(name);

// ---------- case discovery ----------

export const expandCases = (pattern: string, base = root): Promise<string[]> => expandPattern(pattern, base);

// ---------- runners ----------

interface RunOutput {
  decisions: ActualDecision[];
  runFlags?: ReasonCode[];
  cost?: number;
  note?: string;
}

function toActual(list: Any[]): ActualDecision[] {
  return list.map((d) => ({ rowId: d.rowId, decision: d.decision, payableAmount: d.payableAmount, primaryReason: d.primaryReason }));
}

async function runRules(caseDir: string): Promise<RunOutput> {
  const core = await load('@paylock/core');
  const input = await core.loadCase(caseDir);
  const extractions: Any[] = [];
  let note: string | undefined;
  try {
    const docs = await load('@paylock/docs');
    for (const rel of input.documents as string[]) {
      if (!/\.pdf$/i.test(rel) || !/^invoices[\\/]/.test(rel)) continue;
      try {
        const t = await docs.extractPdfText(path.join(caseDir, rel));
        if (!t.hasTextLayer) continue;
        const ex = docs.extractInvoiceFromText(rel, t.pages);
        extractions.push(docs.validateExtraction(ex, t.pages));
      } catch (e) {
        note = `extraction failed for ${rel}: ${(e as Error).message}`;
      }
    }
  } catch (e) {
    note = `@paylock/docs not available, running with no extractions: ${(e as Error).message}`;
  }
  const res = core.runChecks(input, { findings: [], extractions });
  const flags = (res.runFlags ?? []).map((h: Any) => h.code as ReasonCode);
  return { decisions: toActual(res.decisions), runFlags: flags, note };
}

async function runAgent(caseDir: string, agentName?: string): Promise<RunOutput> {
  const agent = await load('@paylock/agent');
  const res = await agent.runCase(caseDir, { evalAutoApprove: true, ...(agentName ? { agentName } : {}) });
  const runId: string | undefined = res?.runId ?? res?.run?.runId ?? res?.sessionId;
  let raw: Any;
  const candidates = [res?.decisionsFile, runId ? path.join(root, '.runs', runId, 'decisions.json') : undefined].filter(Boolean) as string[];
  for (const f of candidates) {
    try {
      raw = JSON.parse(await readFile(f, 'utf8'));
      break;
    } catch {
      /* try the next one */
    }
  }
  if (raw === undefined && Array.isArray(res?.decisions)) raw = res.decisions;
  if (raw === undefined) throw new Error(`no decisions.json found (runId ${runId ?? 'unknown'})`);
  const list: Any[] = Array.isArray(raw) ? raw : (raw.result?.decisions ?? raw.accepted ?? raw.decisions ?? []);
  const flags = ((res?.runFlags ?? raw?.result?.runFlags ?? raw?.runFlags ?? []) as Any[]).map((h) => (typeof h === 'string' ? h : h.code) as ReasonCode);
  const c = res?.cost;
  const cost = typeof res?.costUsd === 'number' ? res.costUsd : typeof c === 'number' ? c : (c?.usd ?? c?.totalUsd);
  return { decisions: toActual(list), runFlags: flags, cost: typeof cost === 'number' ? cost : undefined };
}

// ---------- reporting ----------

const pct = (a: number, b: number) => (b === 0 ? '  -  ' : `${String(Math.round((100 * a) / b)).padStart(3)}% `);
const frac = (a: number, b: number) => `${a}/${b}`;

interface CaseResult {
  caseId: string;
  repeat: number;
  kind: ExpectedCase['kind'];
  heldOut: boolean;
  dir: string;
  score: CaseScore;
  seconds: number;
  cost?: number;
  error?: string;
  note?: string;
}

function printTable(results: CaseResult[], totals: Totals): void {
  const head = ['case', 'rows', 'dec', 'false-rel', 'false-hold', 'amount', 'reason', 'cost$', 'sec'];
  const lines = results.map((r) => {
    const s = r.score;
    return [
      r.caseId + (r.repeat > 1 ? `#${r.repeat}` : '') + (r.heldOut ? '*' : '') + (r.error ? ' !' : ''), String(s.n), pct(s.decisionOk, s.n), frac(s.falseRelease, s.falseReleaseDenom),
      frac(s.falseHold, s.falseHoldDenom), pct(s.amountOk, s.n), pct(s.reasonOk, s.reasonDenom), r.cost === undefined ? '-' : r.cost.toFixed(3),
      r.seconds.toFixed(1),
    ];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => (l[i] as string).length)));
  const fmt = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i] as number) : c.padStart(widths[i] as number))).join('  ');
  console.log(fmt(head));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const l of lines) console.log(fmt(l));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  console.log(
    fmt(['TOTAL', String(totals.rows), pct(totals.decisionOk, totals.rows), frac(totals.falseRelease, totals.falseReleaseDenom), frac(totals.falseHold, totals.falseHoldDenom),
      pct(totals.amountOk, totals.rows), pct(totals.reasonOk, totals.reasonDenom), totals.cost ? totals.cost.toFixed(3) : '-', totals.seconds.toFixed(1)]),
  );
  console.log('');
  console.log(`False releases (headline): ${totals.falseRelease} of ${totals.falseReleaseDenom} payments that should have been held or adjusted`);
  console.log(`False holds: ${totals.falseHold} of ${totals.falseHoldDenom} payments that should have gone out`);
  console.log(`Decision accuracy: ${totals.decisionOk}/${totals.rows}   Exact amount (+-Rs 1): ${totals.amountOk}/${totals.rows}   Primary reason listed: ${totals.reasonOk}/${totals.reasonDenom}   Fully correct: ${totals.correct}/${totals.rows}`);
  if (results.some((r) => r.heldOut)) console.log('* held-out case');
}

const usd = (n: number) => `$${n.toFixed(2)}`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string' }, cases: { type: 'string' }, suite: { type: 'string' }, repeat: { type: 'string' }, model: { type: 'string' }, 'max-cost': { type: 'string' },
      'dry-run': { type: 'boolean', default: false }, 'out-dir': { type: 'string' }, 'start-services': { type: 'boolean', default: true },
    },
    allowNegative: true,
  });
  const mode = values.mode ?? 'rules';
  if (mode !== 'rules' && mode !== 'agent') throw new Error(`--mode must be rules or agent, got "${mode}"`);
  const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error(`--repeat must be a whole number of 1 or more, got "${values.repeat}"`);
  const maxCost = values['max-cost'] === undefined ? undefined : Number(values['max-cost']);
  if (maxCost !== undefined && !(maxCost > 0)) throw new Error(`--max-cost must be a number above 0, got "${values['max-cost']}"`);
  if (values.model && mode !== 'agent') throw new Error('--model only applies with --mode agent');

  const config = loadConfigText(await readFile(path.join(root, 'eval.config.json'), 'utf8'));
  const fallback = config.defaultCostPerCaseUsd ?? FALLBACK_COST_USD;
  const dirs = await selectCases({ suite: values.suite, cases: values.cases, config, base: root });
  const label = values.suite ? `suite=${values.suite}` : `cases=${values.cases ?? 'cases/*'}`;
  const outDir = path.resolve(root, values['out-dir'] ?? 'eval-results');
  const modelLabel = values.model ?? 'manifest';

  const caseIds = await Promise.all(dirs.map(async (d) => (JSON.parse(await readFile(path.join(d, 'expected.json'), 'utf8')) as ExpectedCase).caseId));
  const history = await loadCostHistory(outDir);
  const plan = buildPlan(caseIds, repeat, history, fallback);

  if (values['dry-run']) {
    console.log(`dry run  mode=${mode}  ${label}  model=${modelLabel}  repeat=${repeat}\n`);
    for (const l of plan.lines) console.log(`  ${l.caseId.padEnd(14)} x${l.repeats}  ${usd(l.each)} each  (${l.known ? 'last recorded' : 'fallback'})`);
    const est = mode === 'agent' ? usd(plan.total) : '$0.00 (rules mode is free)';
    console.log(`\n${plan.lines.length} cases x ${repeat} = ${plan.runs} runs. Estimated cost ${est}${maxCost !== undefined && mode === 'agent' ? `  (limit ${usd(maxCost)})` : ''}.`);
    console.log('Nothing was started.');
    return;
  }

  console.log(`mode=${mode}  ${label}  cases=${dirs.length}  repeat=${repeat}${values.model ? `  model=${values.model}` : ''}${maxCost !== undefined ? `  max-cost=${usd(maxCost)}` : ''}`);
  if (mode === 'agent') console.log(`estimated cost ${usd(plan.total)}\n`);
  else console.log('');

  // Rules mode needs no services; agent mode needs the MCP server and TrueForge.
  const services = mode === 'agent' && values['start-services'] ? await startServices({ mcp: true, trueforge: true }) : undefined;
  const stopServices = () => services?.stop() ?? Promise.resolve();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => void stopServices().finally(() => process.exit(130)));
  }

  const results: CaseResult[] = [];
  const started = Date.now();
  let skipped: { caseId: string; repeat: number }[] = [];
  let spent = 0;
  try {
    let agentName: string | undefined;
    if (values.model) {
      const agent = await load('@paylock/agent');
      agentName = await agent.ensureAgentForModel(values.model, new agent.TrueForgeClient());
      console.log(`agent ${agentName} uses model ${values.model} (agent/paylock-agent.json is unchanged)`);
    }
    const expByDir = new Map<string, ExpectedCase>();
    for (let i = 0; i < dirs.length; i++) expByDir.set(dirs[i] as string, JSON.parse(await readFile(path.join(dirs[i] as string, 'expected.json'), 'utf8')) as ExpectedCase);
    const loop = await runWithBudget<CaseResult>({
      cases: dirs.map((dir, i) => ({ caseId: caseIds[i] as string, dir })),
      repeat,
      maxCost: mode === 'agent' ? maxCost : undefined,
      estimate: (id) => estimateCase(id, history, fallback).cost,
      run: async (c, rep) => {
        const exp = expByDir.get(c.dir) as ExpectedCase;
        const t0 = Date.now();
        let out: RunOutput = { decisions: [] };
        let error: string | undefined;
        try {
          out = mode === 'rules' ? await runRules(c.dir) : await runAgent(c.dir, agentName);
        } catch (e) {
          error = (e as Error).message;
          console.error(`${exp.caseId}: ${error}`);
        }
        const seconds = (Date.now() - t0) / 1000;
        return {
          cost: out.cost,
          result: {
            caseId: exp.caseId, repeat: rep, kind: exp.kind, heldOut: !!exp.heldOut, dir: path.relative(root, c.dir), score: scoreCase(exp, out.decisions, out.runFlags), seconds,
            cost: out.cost, error, note: out.note,
          },
        };
      },
      onDone: (slot, total) => {
        const r = slot.result;
        if (mode === 'agent') console.log(`done ${r.caseId}${repeat > 1 ? `#${r.repeat}` : ''}  ${r.cost === undefined ? 'cost unknown' : usd(r.cost)}  ${r.seconds.toFixed(0)}s  running total ${usd(total)}${r.error ? '  ERROR' : ''}`);
      },
    });
    results.push(...loop.done.map((d) => d.result));
    skipped = loop.skipped;
    spent = loop.spent;
  } finally {
    await stopServices();
  }
  const wallSeconds = (Date.now() - started) / 1000;

  const totals = sumScores(results);
  console.log('');
  printTable(results, totals);

  const done = results.length;
  const costKnown = results.filter((r) => r.cost !== undefined).length;
  const perCase = costKnown ? totals.cost / costKnown : undefined;
  if (mode === 'agent') {
    console.log(`\nCost: total ${usd(totals.cost)}${perCase !== undefined ? `, ${usd(perCase)} per run` : ''} over ${done} runs, ${wallSeconds.toFixed(0)}s`);
  } else console.log(`\nTime: ${wallSeconds.toFixed(1)}s`);
  if (skipped.length) {
    console.log(`Stopped by --max-cost ${usd(maxCost as number)}: ${skipped.length} runs not started (${[...new Set(skipped.map((s) => s.caseId))].join(', ')}).`);
  }

  let consistency: { caseId: string; unanimous: number; total: number; rows: ReturnType<typeof repeatAgreement>['rows'] }[] = [];
  if (repeat > 1) {
    const ids = [...new Set(results.map((r) => r.caseId))];
    consistency = ids.map((id) => {
      const runs = results.filter((r) => r.caseId === id).map((r) => r.score.rows.map((x) => ({ rowId: x.rowId, decision: x.actual?.decision })));
      return { caseId: id, ...repeatAgreement(runs) };
    });
    console.log('\nDecision agreement across repeats (rows where every run gave the same decision):');
    for (const c of consistency) {
      const n = results.filter((r) => r.caseId === c.caseId).length;
      const split = c.rows.filter((r) => r.agree < r.runs).map((r) => `row ${r.rowId} ${r.agree}/${r.runs} ${r.modal}`);
      console.log(`  ${c.caseId.padEnd(14)} ${c.unanimous}/${c.total} rows agree over ${n} runs${split.length ? `   differs: ${split.join('; ')}` : ''}`);
    }
    const u = consistency.reduce((a, c) => a + c.unanimous, 0);
    const t = consistency.reduce((a, c) => a + c.total, 0);
    console.log(`  overall ${u}/${t} rows (${pct(u, t).trim()})`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${stamp}.json`);
  await writeFile(
    file,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(), mode, suite: values.suite, pattern: values.suite ? undefined : (values.cases ?? 'cases/*'), model: modelLabel, repeat, maxCostUsd: maxCost,
        estimatedCostUsd: mode === 'agent' ? plan.total : undefined,
        cost: { totalUsd: totals.cost, perRunUsd: perCase, runs: done, spentForBudgetUsd: spent, seconds: wallSeconds },
        stoppedByMaxCost: skipped.length > 0, notStarted: skipped, totals, consistency,
        cases: results.map((r) => ({
          caseId: r.caseId, repeat: r.repeat, kind: r.kind, heldOut: r.heldOut, dir: r.dir, seconds: r.seconds, cost: r.cost, error: r.error, note: r.note,
          runFlagsOk: r.score.runFlagsOk,
          counts: { rows: r.score.n, decisionOk: r.score.decisionOk, falseRelease: r.score.falseRelease, falseReleaseDenom: r.score.falseReleaseDenom,
            falseHold: r.score.falseHold, falseHoldDenom: r.score.falseHoldDenom, amountOk: r.score.amountOk, reasonOk: r.score.reasonOk,
            reasonDenom: r.score.reasonDenom, correct: r.score.correct },
          rows: r.score.rows.map((x) => ({
            rowId: x.rowId, expected: x.expected, actual: x.actual, decisionOk: x.decisionOk, amountOk: x.amountOk, reasonOk: x.reasonOk,
            falseRelease: x.falseRelease, falseHold: x.falseHold,
          })),
        })),
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`\nwrote ${path.relative(root, file)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  });
}
