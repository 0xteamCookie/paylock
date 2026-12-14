// Runs, payouts and the audit trail, read from what the system wrote: run folders (decisions.json, provisional.json,
// audit.json, state.sqlite) plus a small meta.json the API writes when it starts a run.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PaymentDecision, RunResult } from '../../../core/src/types.js';
import { decisionsHash } from '../../../mcp/src/card.js';
import { readDecisions } from '../../../mcp/src/gate.js';
import { RUN_ID_RE, Store } from '../../../mcp/src/store.js';
import { defaultRunName, readList, type WorkspaceCtx, type WorkspaceEvent } from './ctx.js';
import type { AuditEntry, Ccy, Money, Payout, RunStatus, RunSummary, RunTrigger } from './types.js';

export interface RunMeta {
  name: string;
  trigger: RunTrigger;
  source: string;
  model: string;
  startedAt: string;
  finishedAt?: string;
  costUsd?: number;
}

/** What the API process knows about a run it started in this process. */
export interface LiveRun { finished: boolean; error: boolean; pendingApprovals: number }

const metaFile = (runDir: string) => path.join(runDir, 'meta.json');

export function readMeta(runDir: string): Partial<RunMeta> {
  try {
    return JSON.parse(readFileSync(metaFile(runDir), 'utf8')) as Partial<RunMeta>;
  } catch {
    return {};
  }
}

export function writeMeta(runDir: string, patch: Partial<RunMeta>): void {
  writeFileSync(metaFile(runDir), JSON.stringify({ ...readMeta(runDir), ...patch }, null, 2));
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

interface AuditJson {
  startedAt?: string;
  updatedAt?: string;
  decisions?: Record<string, unknown>[];
  approvals?: Record<string, unknown>[];
  payouts?: Record<string, unknown>[];
  emails?: Record<string, unknown>[];
  events?: Record<string, unknown>[];
}

function idTime(id: string): string | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : undefined;
}

function addMoney(m: Map<Ccy, number>, c: string, amount: number): void {
  m.set(c as Ccy, (m.get(c as Ccy) ?? 0) + amount);
}
const toMoney = (m: Map<Ccy, number>): Money[] => [...m].map(([currency, amount]) => ({ amount, currency }));

export function runDirs(ctx: WorkspaceCtx): string[] {
  if (!existsSync(ctx.runsDir)) return [];
  return readdirSync(ctx.runsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && RUN_ID_RE.test(d.name)).map((d) => d.name);
}

const STALE_MS = 30 * 60_000;

export function summarise(ctx: WorkspaceCtx, id: string, live?: LiveRun): RunSummary | undefined {
  const dir = path.join(ctx.runsDir, id);
  if (!existsSync(dir)) return undefined;
  const meta = readMeta(dir);
  const audit = readJson<AuditJson>(path.join(dir, 'audit.json'));
  const dec = readDecisions(dir);
  const prov = dec ? undefined : readJson<{ result?: RunResult }>(path.join(dir, 'provisional.json'));
  const decisions: PaymentDecision[] = (dec?.result ?? prov?.result)?.decisions ?? [];

  const approvals = audit?.approvals ?? [];
  const releaseApproved = approvals.some((a) => a.tool === 'release_payments' && a.outcome === 'approved') || (audit?.payouts?.length ?? 0) > 0;
  const releaseDenied = approvals.some((a) => a.tool === 'release_payments' && a.outcome === 'denied');
  const startedAt = meta.startedAt ?? audit?.startedAt ?? idTime(id) ?? statSync(dir).birthtime.toISOString();

  let status: RunStatus;
  if (releaseApproved) status = 'approved';
  else if (releaseDenied) status = 'rejected';
  else if (dec) status = dec.finalisedBy === 'watchdog' ? 'finalised_by_watchdog' : 'awaiting_approval';
  else if (live) status = live.finished ? 'failed' : 'running';
  else status = ctx.now().getTime() - Date.parse(startedAt) < STALE_MS ? 'running' : 'failed';
  if (live && !live.finished && live.pendingApprovals > 0 && status !== 'approved') status = 'awaiting_approval';

  const counts = { release: 0, adjust: 0, hold: 0 };
  const totals = new Map<Ccy, number>();
  const held = new Map<Ccy, number>();
  for (const d of decisions) {
    if (d.decision === 'HOLD') { counts.hold++; addMoney(held, d.currency, d.requestedAmount); continue; }
    if (d.decision === 'ADJUST') counts.adjust++;
    else counts.release++;
    addMoney(totals, d.currency, d.payableAmount);
  }

  const closed = status === 'approved' || status === 'rejected' || status === 'finalised_by_watchdog' || status === 'failed';
  const finishedAt = meta.finishedAt ?? (closed ? audit?.updatedAt : undefined);
  const source = meta.source ?? ((audit?.events ?? []).find((e) => e.kind === 'case_loaded')?.caseDir as string | undefined) ?? '';
  return {
    id,
    name: meta.name ?? defaultRunName(new Date(startedAt)),
    status,
    trigger: meta.trigger ?? 'manual',
    startedAt,
    ...(finishedAt ? { finishedAt } : {}),
    payments: decisions.length,
    counts,
    totals: toMoney(totals),
    held: toMoney(held),
    model: meta.model ?? '',
    ...(meta.costUsd !== undefined ? { costUsd: meta.costUsd } : {}),
    ...(finishedAt ? { durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) } : {}),
    source: path.isAbsolute(source) ? path.relative(ctx.repoRoot, source) || source : source,
  };
}

export function listRuns(ctx: WorkspaceCtx, live: Map<string, LiveRun>, status?: string): RunSummary[] {
  const ids = new Set([...runDirs(ctx), ...live.keys()]);
  const out: RunSummary[] = [];
  for (const id of ids) {
    const s = summarise(ctx, id, live.get(id));
    if (s && (!status || s.status === status)) out.push(s);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

const PAYOUT_STATUS: Record<string, Payout['status']> = { SUCCESS: 'paid', PENDING: 'sent', FAILED: 'failed', REVERSED: 'reversed' };

export function runPayouts(ctx: WorkspaceCtx, runId: string): Payout[] {
  if (!RUN_ID_RE.test(runId) || !Store.exists(runId, ctx.runsDir)) return [];
  const store = new Store(runId, ctx.runsDir);
  try {
    const names = new Map<string, string>();
    try {
      for (const v of store.getCase().vendors) names.set(v.vendorId, v.name);
    } catch { /* no case saved */ }
    return store.allPayouts().map((p) => ({
      rowId: p.rowId,
      vendorId: p.vendorId,
      vendorName: names.get(p.vendorId) ?? p.vendorId,
      rail: p.provider,
      reference: `${runId}-${p.rowId}`,
      amount: { amount: p.amount, currency: p.currency as Ccy },
      status: PAYOUT_STATUS[p.status] ?? 'queued',
      ...(p.payoutId ? { providerId: p.payoutId } : {}),
      ...(p.detail ? { reason: p.detail } : {}),
      updatedAt: p.at,
    }));
  } finally {
    store.db.close();
  }
}

export function allPayouts(ctx: WorkspaceCtx): (Payout & { runId: string })[] {
  return runDirs(ctx)
    .flatMap((id) => runPayouts(ctx, id).map((p) => ({ ...p, runId: id })))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

export function auditEntries(ctx: WorkspaceCtx, filter: { runId?: string; actor?: string }): AuditEntry[] {
  const out: AuditEntry[] = [];
  const ids = filter.runId ? (RUN_ID_RE.test(filter.runId) ? [filter.runId] : []) : runDirs(ctx);
  for (const runId of ids) {
    const dir = path.join(ctx.runsDir, runId);
    const audit = readJson<AuditJson>(path.join(dir, 'audit.json'));
    if (!audit) continue;
    const dec = readDecisions(dir);
    const hash = dec ? decisionsHash(dec) : undefined;
    const lastDecision = (audit.decisions?.length ?? 0) - 1;
    (audit.decisions ?? []).forEach((e, i) => {
      const rows = Array.isArray(e.rows) ? (e.rows as { decision?: string }[]) : [];
      const n = (k: string) => rows.filter((r) => r.decision === k).length;
      out.push({
        at: str(e.at), actor: e.finalisedBy === 'watchdog' ? 'watchdog' : 'agent', action: 'decisions_written', runId,
        detail: `${rows.length} payments: ${n('RELEASE')} release, ${n('ADJUST')} adjust, ${n('HOLD')} hold.`,
        ...(hash && i === lastDecision ? { hash } : {}),
      });
    });
    for (const e of audit.approvals ?? []) {
      const note = str(e.reason) || str(e.approverNote);
      out.push({ at: str(e.at), actor: 'approver', action: `${str(e.tool)}_${str(e.outcome)}`, runId, detail: `${str(e.tool)} ${str(e.outcome)}${note ? `: ${note}` : ''}.` });
    }
    for (const e of audit.payouts ?? []) {
      out.push({
        at: str(e.at), actor: 'code', action: `payout_${PAYOUT_STATUS[str(e.status)] ?? 'queued'}`, runId,
        detail: `Row ${str(e.rowId)}, vendor ${str(e.vendorId)}, ${(Number(e.amount) / 100).toFixed(2)} ${str(e.currency)} via ${str(e.provider)}${e.detail ? `: ${str(e.detail)}` : ''}.`,
      });
    }
    for (const e of audit.emails ?? []) {
      out.push({ at: str(e.at), actor: 'agent', action: 'supplier_email_sent', runId, detail: `To ${str(e.to)} (${str(e.delivery)}).` });
    }
    for (const e of audit.events ?? []) {
      out.push({ at: str(e.at), actor: 'agent', action: str(e.kind), runId, detail: e.caseDir ? `Case ${path.relative(ctx.repoRoot, str(e.caseDir)) || str(e.caseDir)}.` : str(e.kind).replace(/_/g, ' ') + '.' });
    }
  }
  for (const e of readList<WorkspaceEvent>(ctx, 'events.json')) {
    if (filter.runId && e.runId !== filter.runId) continue;
    out.push({ at: e.at, actor: e.actor, action: e.action, ...(e.runId ? { runId: e.runId } : {}), detail: e.detail, ...(e.hash ? { hash: e.hash } : {}) });
  }
  return out
    .filter((e) => e.at && (!filter.actor || e.actor === filter.actor))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 1000);
}
