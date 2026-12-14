// Eval harness: npm run eval [-- --mode rules|agent] [--cases "cases/*"] [--no-start-services]
//   rules: the rules-only baseline. loadCase + runChecks from @paylock/core, no agent findings, and only
//          extractions that come from a PDF text layer (scans and photos are not read).
//   agent: runCase from @paylock/agent with evalAutoApprove, then reads .runs/<runId>/decisions.json.
// Services: by default the MCP server (and TrueForge in agent mode) are started when not already running and
// stopped afterwards. Pass --no-start-services to use only what you started yourself.
// Core, docs and agent are built by other people, so they are imported by name at run time.
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ExpectedCase, ReasonCode } from '../packages/core/src/types.js';
import { startServices } from './lib/services.js';
import { scoreCase, sumScores } from './lib/score.js';
import type { ActualDecision, CaseScore, Totals } from './lib/score.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const load = (name: string): Promise<Any> => import(name);

// ---------- case discovery ----------

function globToRegex(g: string): RegExp {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
}

async function isCase(dir: string): Promise<boolean> {
  try {
    return (await stat(path.join(dir, 'expected.json'))).isFile();
  } catch {
    return false;
  }
}

export async function expandCases(pattern: string, base = root): Promise<string[]> {
  const norm = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  const dirPart = idx >= 0 ? norm.slice(0, idx) : '.';
  const basePat = idx >= 0 ? norm.slice(idx + 1) : norm;
  const parent = path.resolve(base, dirPart);
  if (!/[*?]/.test(basePat)) {
    const one = path.join(parent, basePat);
    return (await isCase(one)) ? [one] : [];
  }
  const re = globToRegex(basePat);
  const out: string[] = [];
  for (const e of await readdir(parent, { withFileTypes: true })) {
    if (e.isDirectory() && re.test(e.name) && (await isCase(path.join(parent, e.name)))) out.push(path.join(parent, e.name));
  }
  return out.sort();
}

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

async function runAgent(caseDir: string): Promise<RunOutput> {
  const agent = await load('@paylock/agent');
  const res = await agent.runCase(caseDir, { evalAutoApprove: true });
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
  const list: Any[] = Array.isArray(raw) ? raw : (raw.accepted ?? raw.decisions ?? []);
  const flags = ((res?.runFlags ?? raw?.runFlags ?? []) as Any[]).map((h) => (typeof h === 'string' ? h : h.code) as ReasonCode);
  const c = res?.cost;
  const cost = typeof c === 'number' ? c : (c?.usd ?? c?.totalUsd ?? res?.costUsd);
  return { decisions: toActual(list), runFlags: flags, cost: typeof cost === 'number' ? cost : undefined };
}

// ---------- reporting ----------

const pct = (a: number, b: number) => (b === 0 ? '  -  ' : `${String(Math.round((100 * a) / b)).padStart(3)}% `);
const frac = (a: number, b: number) => `${a}/${b}`;

interface CaseResult {
  caseId: string;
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
      r.caseId + (r.heldOut ? '*' : '') + (r.error ? ' !' : ''), String(s.n), pct(s.decisionOk, s.n), frac(s.falseRelease, s.falseReleaseDenom),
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

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { mode: { type: 'string' }, cases: { type: 'string' }, 'out-dir': { type: 'string' }, 'start-services': { type: 'boolean', default: true } },
    allowNegative: true,
  });
  const mode = values.mode ?? 'rules';
  if (mode !== 'rules' && mode !== 'agent') throw new Error(`--mode must be rules or agent, got "${mode}"`);
  const pattern = values.cases ?? 'cases/*';
  const dirs = await expandCases(pattern);
  if (dirs.length === 0) throw new Error(`no cases match "${pattern}" (a case folder needs expected.json)`);
  console.log(`mode=${mode}  cases=${dirs.length}  pattern=${pattern}\n`);

  // Rules mode needs no services; agent mode needs the MCP server and TrueForge.
  const services = mode === 'agent' && values['start-services'] ? await startServices({ mcp: true, trueforge: true }) : undefined;
  const stopServices = () => services?.stop() ?? Promise.resolve();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => void stopServices().finally(() => process.exit(130)));
  }

  const results: CaseResult[] = [];
  try {
    for (const dir of dirs) {
      const exp = JSON.parse(await readFile(path.join(dir, 'expected.json'), 'utf8')) as ExpectedCase;
      const t0 = Date.now();
      let out: RunOutput = { decisions: [] };
      let error: string | undefined;
      try {
        out = mode === 'rules' ? await runRules(dir) : await runAgent(dir);
      } catch (e) {
        error = (e as Error).message;
        console.error(`${exp.caseId}: ${error}`);
      }
      const seconds = (Date.now() - t0) / 1000;
      results.push({
        caseId: exp.caseId, kind: exp.kind, heldOut: !!exp.heldOut, dir: path.relative(root, dir), score: scoreCase(exp, out.decisions, out.runFlags), seconds,
        cost: out.cost, error, note: out.note,
      });
    }

  } finally {
    await stopServices();
  }

  const totals = sumScores(results);
  printTable(results, totals);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(root, values['out-dir'] ?? 'eval-results');
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${stamp}.json`);
  await writeFile(
    file,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(), mode, pattern, totals,
        cases: results.map((r) => ({
          caseId: r.caseId, kind: r.kind, heldOut: r.heldOut, dir: r.dir, seconds: r.seconds, cost: r.cost, error: r.error, note: r.note,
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
