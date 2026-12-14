// Eval selection, repeat agreement, cost estimate and the budget stop. No I/O to the gateway: the runner is passed in.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export interface EvalConfig {
  suites: Record<string, string[]>;
  defaultCostPerCaseUsd?: number;
}

export const FALLBACK_COST_USD = 0.65;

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

/** One path pattern such as "cases/case-0*" or "samples/clean-week". The last segment may hold * and ?. */
export async function expandCases(pattern: string, base: string): Promise<string[]> {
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
  try {
    for (const e of await readdir(parent, { withFileTypes: true })) {
      if (e.isDirectory() && re.test(e.name) && (await isCase(path.join(parent, e.name)))) out.push(path.join(parent, e.name));
    }
  } catch {
    return [];
  }
  return out.sort();
}

/** A bare name or glob ("case-01", "heldout-*") is looked up in cases/ then samples/. Anything with a slash is a path pattern. */
export async function resolveItem(item: string, base: string): Promise<string[]> {
  const t = item.trim();
  if (!t) return [];
  if (/[\\/]/.test(t)) return expandCases(t, base);
  for (const dir of ['cases', 'samples']) {
    const hit = await expandCases(`${dir}/${t}`, base);
    if (hit.length > 0) return hit;
  }
  return [];
}

export function loadConfigText(text: string): EvalConfig {
  const cfg = JSON.parse(text) as EvalConfig;
  if (!cfg || typeof cfg.suites !== 'object') throw new Error('eval.config.json needs a "suites" object');
  return cfg;
}

/** Resolve a suite name or a comma list into case folders (deduplicated, in the order given). Throws on an unknown name or an item that matches nothing. */
export async function selectCases(opts: { suite?: string; cases?: string; config: EvalConfig; base: string }): Promise<string[]> {
  if (opts.suite && opts.cases) throw new Error('use --suite or --cases, not both');
  let items: string[];
  if (opts.suite) {
    const s = opts.config.suites[opts.suite];
    if (!s) throw new Error(`unknown suite "${opts.suite}". Known suites: ${Object.keys(opts.config.suites).join(', ')}`);
    items = s;
  } else {
    items = (opts.cases ?? 'cases/*').split(',');
  }
  const out: string[] = [];
  for (const item of items) {
    if (!item.trim()) continue;
    const hit = await resolveItem(item, opts.base);
    if (hit.length === 0) throw new Error(`no case matches "${item.trim()}" (a case folder needs expected.json)`);
    for (const d of hit) if (!out.includes(d)) out.push(d);
  }
  if (out.length === 0) throw new Error('no cases selected');
  return out;
}

// ---------- repeat agreement ----------

export interface RepeatRow {
  rowId: number;
  decisions: string[];
  /** The decision most runs gave (ties go to the one seen first). */
  modal: string;
  /** Runs that gave the modal decision, out of runs. */
  agree: number;
  runs: number;
  agreement: number;
}

/** runs: one entry per repeat, each a list of {rowId, decision}. A row missing from a run counts as "MISSING". */
export function repeatAgreement(runs: { rowId: number; decision?: string }[][]): { rows: RepeatRow[]; unanimous: number; total: number } {
  const ids: number[] = [];
  for (const r of runs) for (const d of r) if (!ids.includes(d.rowId)) ids.push(d.rowId);
  ids.sort((a, b) => a - b);
  const rows = ids.map((rowId): RepeatRow => {
    const decisions = runs.map((r) => r.find((d) => d.rowId === rowId)?.decision ?? 'MISSING');
    const counts = new Map<string, number>();
    for (const d of decisions) counts.set(d, (counts.get(d) ?? 0) + 1);
    let modal = decisions[0] ?? 'MISSING';
    let agree = 0;
    for (const [d, n] of counts) if (n > agree) { modal = d; agree = n; }
    return { rowId, decisions, modal, agree, runs: decisions.length, agreement: decisions.length ? agree / decisions.length : 1 };
  });
  return { rows, unanimous: rows.filter((r) => r.agree === r.runs).length, total: rows.length };
}

// ---------- cost estimate ----------

export interface CostHistory {
  /** caseId -> last recorded cost, newest result file wins. */
  byCase: Map<string, { cost: number; model?: string }>;
}

/** Read eval-results/*.json (agent runs only) in file-name order; the newest cost per case wins. */
export async function loadCostHistory(dir: string): Promise<CostHistory> {
  const byCase: CostHistory['byCase'] = new Map();
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return { byCase };
  }
  for (const f of files) {
    try {
      const j = JSON.parse(await readFile(path.join(dir, f), 'utf8')) as { mode?: string; model?: string; cases?: { caseId: string; cost?: number }[] };
      if (j.mode !== 'agent') continue;
      for (const c of j.cases ?? []) if (typeof c.cost === 'number' && c.cost > 0) byCase.set(c.caseId, { cost: c.cost, model: j.model });
    } catch {
      /* skip unreadable files */
    }
  }
  return { byCase };
}

export function estimateCase(caseId: string, history: CostHistory, fallback = FALLBACK_COST_USD): { cost: number; known: boolean } {
  const h = history.byCase.get(caseId);
  return h ? { cost: h.cost, known: true } : { cost: fallback, known: false };
}

export interface Plan {
  lines: { caseId: string; repeats: number; each: number; known: boolean }[];
  runs: number;
  total: number;
}

export function buildPlan(caseIds: string[], repeat: number, history: CostHistory, fallback = FALLBACK_COST_USD): Plan {
  const lines = caseIds.map((caseId) => ({ caseId, repeats: repeat, ...(({ cost, known }) => ({ each: cost, known }))(estimateCase(caseId, history, fallback)) }));
  return { lines, runs: caseIds.length * repeat, total: lines.reduce((s, l) => s + l.each * l.repeats, 0) };
}

// ---------- the loop with a budget ----------

export interface RunSlot<T> {
  caseId: string;
  dir: string;
  repeat: number;
  result: T;
  /** Cost the run reported, if any. */
  cost?: number;
}

export interface LoopOutcome<T> {
  done: RunSlot<T>[];
  /** Runs not started because the budget would have been passed. */
  skipped: { caseId: string; repeat: number }[];
  spent: number;
}

/**
 * Runs every (case, repeat), case by case. Before each run it stops if spent plus the estimate for that run would pass maxCost;
 * the run in flight always finishes. A run that reports no cost counts as its estimate toward the budget.
 */
export async function runWithBudget<T>(opts: {
  cases: { caseId: string; dir: string }[];
  repeat: number;
  maxCost?: number;
  estimate: (caseId: string) => number;
  run: (c: { caseId: string; dir: string }, repeat: number) => Promise<{ result: T; cost?: number }>;
  onDone?: (slot: RunSlot<T>, spent: number) => void;
}): Promise<LoopOutcome<T>> {
  const done: RunSlot<T>[] = [];
  const skipped: { caseId: string; repeat: number }[] = [];
  let spent = 0;
  let stopped = false;
  for (const c of opts.cases) {
    for (let repeat = 1; repeat <= opts.repeat; repeat++) {
      const est = opts.estimate(c.caseId);
      if (!stopped && opts.maxCost !== undefined && spent + est > opts.maxCost) stopped = true;
      if (stopped) {
        skipped.push({ caseId: c.caseId, repeat });
        continue;
      }
      const out = await opts.run(c, repeat);
      spent += out.cost ?? est;
      const slot: RunSlot<T> = { caseId: c.caseId, dir: c.dir, repeat, result: out.result, cost: out.cost };
      done.push(slot);
      opts.onDone?.(slot, spent);
    }
  }
  return { done, skipped, spent };
}
