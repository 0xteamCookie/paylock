// Approval requests as rows in workspace.db: written when an agent asks, when a first signer signs and when someone decides,
// so the Approvals page survives a reload. Requests still pending when the API restarts can no longer be answered and are
// marked expired. Only the API process answers approvals, so these rows are not rebuilt from files.
import path from 'node:path';
import { add, getIndex, where } from './db.js';
import { defaultRunName, emit, type WorkspaceCtx } from './ctx.js';
import { BadQuery, parsePageQuery, param, type PageQuery, type Page, type SortSpec } from './paging.js';
import { readMeta, summarise } from './runs.js';
import type { Money } from './types.js';

export interface Approval {
  runId: string; runName: string; toolCallId: string; tool: string; summary: string; totals: Money[]; held: Money[]; hash?: string;
  requestedAt: string; status: 'pending' | 'done'; outcome?: 'approved' | 'denied' | 'expired'; decidedAt?: string; decidedBy?: string;
  dualApproval: boolean; firstSigner?: { name: string; email: string }; needsSecond: boolean;
}

const SORT: SortSpec = { cols: { requestedAt: 'requestedAt' }, default: '-requestedAt' };
const s = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** Totals per currency of the payments on one release card; amounts arrive as "1,23,456.00". */
function cardTotals(args: Record<string, unknown>): Money[] | undefined {
  if (!Array.isArray(args.payments) || !args.payments.length) return undefined;
  const by = new Map<string, number>();
  for (const p of args.payments as { currency?: unknown; amount?: unknown }[]) {
    const minor = Math.round(Number(s(p.amount).replace(/,/g, '')) * 100);
    if (!Number.isFinite(minor) || typeof p.currency !== 'string') return undefined;
    by.set(p.currency, (by.get(p.currency) ?? 0) + minor);
  }
  return [...by].map(([currency, amount]) => ({ amount, currency: currency as Money['currency'] }));
}
const uid = (runId: string, toolCallId: string) => `${runId}:${toolCallId}`;

function save(ctx: WorkspaceCtx, a: Approval): void {
  getIndex(ctx).db.prepare('INSERT OR REPLACE INTO approvals(uid,runId,tool,status,requestedAt,json) VALUES(?,?,?,?,?,?)')
    .run(uid(a.runId, a.toolCallId), a.runId, a.tool, a.status, a.requestedAt, JSON.stringify(a));
  emit(ctx, { type: 'approval.changed', approval: a });
  emit(ctx, { type: 'approvals.changed' });
  emit(ctx, { type: 'runs.changed' });
}

function load(ctx: WorkspaceCtx, runId: string, toolCallId: string): Approval | undefined {
  const r = getIndex(ctx).db.prepare('SELECT json FROM approvals WHERE uid=?').get(uid(runId, toolCallId)) as { json: string } | undefined;
  return r ? (JSON.parse(r.json) as Approval) : undefined;
}

function describe(tool: string, args: Record<string, unknown>, run?: ReturnType<typeof summarise>): string {
  if (tool === 'release_payments') {
    // A run can ask for several releases (dual-approval rows go on their own card), so describe this card's rows.
    const n = Array.isArray(args.payments) ? args.payments.length : 0;
    if (n && run) return `Release ${n} of ${run.payments} payments${args.dualApproval === true ? ', needs two signers' : ''}.`;
    const c = run?.counts;
    return c ? `Release ${c.release + c.adjust} of ${run!.payments} payments (${c.adjust} adjusted, ${c.hold} held).` : 'Release the payments in this run.';
  }
  if (tool === 'update_vendor_bank') return `Change bank details for vendor ${s(args.vendorId) || 'unknown'}.`;
  if (tool === 'send_supplier_query') return `Email ${s(args.to) || 'a supplier'}${args.subject ? `: ${s(args.subject)}` : ''}.`;
  return `Approve ${tool}.`;
}

export function recordApprovalRequested(ctx: WorkspaceCtx, req: { runId: string; toolCallId: string; name: string; args: unknown }): void {
  const args = (req.args && typeof req.args === 'object' ? req.args : {}) as Record<string, unknown>;
  const run = summarise(ctx, req.runId);
  const meta = readMeta(path.join(ctx.runsDir, req.runId));
  const gated = req.name === 'release_payments';
  save(ctx, {
    runId: req.runId, runName: run?.name ?? meta.name ?? defaultRunName(ctx.now()), toolCallId: req.toolCallId, tool: req.name,
    summary: describe(req.name, args, run), totals: gated ? cardTotals(args) ?? run?.totals ?? [] : [], held: gated ? run?.held ?? [] : [],
    ...(typeof args.decisionsHash === 'string' ? { hash: args.decisionsHash } : {}),
    requestedAt: ctx.now().toISOString(), status: 'pending', dualApproval: args.dualApproval === true, needsSecond: false,
  });
}

export function recordFirstSignature(ctx: WorkspaceCtx, runId: string, toolCallId: string, signer: { name: string; email: string }): void {
  const a = load(ctx, runId, toolCallId);
  if (a) save(ctx, { ...a, firstSigner: signer, needsSecond: true });
}

export function recordDecision(ctx: WorkspaceCtx, runId: string, toolCallId: string, outcome: 'approved' | 'denied' | 'expired', by?: string): void {
  const a = load(ctx, runId, toolCallId);
  if (a && a.status === 'pending') save(ctx, { ...a, status: 'done', outcome, decidedAt: ctx.now().toISOString(), ...(by ? { decidedBy: by } : {}), needsSecond: false });
}

/** Marks every request of a run, or (no runId) of every run, that nobody can answer any more. */
export function expirePending(ctx: WorkspaceCtx, runId?: string): void {
  const rows = getIndex(ctx).db.prepare(`SELECT json FROM approvals WHERE status='pending'${runId ? ' AND runId = ?' : ''}`).all(...(runId ? [runId] : [])) as { json: string }[];
  for (const r of rows) {
    const a = JSON.parse(r.json) as Approval;
    recordDecision(ctx, a.runId, a.toolCallId, 'expired');
  }
}

export function listApprovals(ctx: WorkspaceCtx, p: URLSearchParams): Page<Approval> | Approval[] {
  const q: PageQuery = parsePageQuery(p, SORT);
  const w = where();
  const status = param(p, 'status');
  if (status && status !== 'pending' && status !== 'done') throw new BadQuery('status must be pending or done.');
  if (status) add(w, 'status = ?', status);
  const runId = param(p, 'runId');
  if (runId) add(w, 'runId = ?', runId);
  const tool = param(p, 'tool');
  if (tool) add(w, 'tool = ?', tool);
  const r = getIndex(ctx).page<Approval>('approvals', SORT, 'uid', w, q);
  return q.mode === 'page' ? r : r.items;
}
