// The list endpoints: filters and sorts per resource over workspace.db, paged by keyset cursor.
import { add, getIndex, like, where, type Where } from './db.js';
import { BadQuery, flag, parsePageQuery, param, parseWhen, type Page, type PageQuery, type SortSpec } from './paging.js';
import type { LiveRun } from './runs.js';
import type { AuditEntry, InboxItem, Notice, Payout, RunSummary, Vendor } from './types.js';
import type { WorkspaceCtx } from './ctx.js';

export type Listed<T> = Page<T> | T[];

const out = <T>(q: PageQuery, p: Page<T>): Listed<T> => (q.mode === 'page' ? p : p.items);

const RUNS: SortSpec = { cols: { startedAt: 'startedAt', name: 'name', status: 'status', payments: 'payments' }, default: '-startedAt' };
const PAYOUTS: SortSpec = { cols: { updatedAt: 'updatedAt', vendorName: 'vendorName', status: 'status', rowId: 'rowId' }, default: '-updatedAt' };
const RUN_PAYOUTS: SortSpec = { cols: PAYOUTS.cols, default: 'rowId' };
const AUDIT: SortSpec = { cols: { at: 'at', actor: 'actor', action: 'action' }, default: '-at' };
const VENDORS: SortSpec = { cols: { name: 'name', createdOn: 'createdOn', lastPaid: 'lastPaid' }, default: 'name' };
const INBOX: SortSpec = { cols: { receivedAt: 'receivedAt', subject: 'subject' }, default: '-receivedAt' };
const NOTICES: SortSpec = { cols: { at: 'at', kind: 'kind' }, default: '-at' };

const AUDIT_LEGACY_LIMIT = 1000;
export const MAX_ID_FILTER = 200;

/** A comma-separated id list filter (`ids=a,b`). Throws BadQuery past MAX_ID_FILTER ids. */
function idList(p: URLSearchParams, key: string): string[] | undefined {
  const raw = param(p, key);
  if (raw === undefined) return undefined;
  const ids = [...new Set(raw.split(',').map((x) => x.trim()).filter(Boolean))];
  if (ids.length > MAX_ID_FILTER) throw new BadQuery(`${key} takes at most ${MAX_ID_FILTER} ids.`);
  return ids;
}

function inList(w: Where, col: string, ids: string[]): void {
  if (!ids.length) add(w, '0');
  else add(w, `${col} IN (${ids.map(() => '?').join(',')})`, ...ids);
}

export function listRuns(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams): Listed<RunSummary> {
  const q = parsePageQuery(p, RUNS);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  const w = where();
  const status = param(p, 'status');
  if (status) add(w, 'status = ?', status);
  const trigger = param(p, 'trigger');
  if (trigger) add(w, 'trigger = ?', trigger);
  const ids = idList(p, 'ids');
  if (ids) inList(w, 'id', ids);
  like(w, ['name'], param(p, 'q'));
  return out(q, idx.page<RunSummary>('runs', RUNS, 'id', w, q));
}

export function listPayouts(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams, runId?: string): Listed<Payout & { runId: string }> {
  const q = parsePageQuery(p, runId ? RUN_PAYOUTS : PAYOUTS);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  const w = where();
  const run = runId ?? param(p, 'runId');
  if (run) add(w, 'runId = ?', run);
  const status = param(p, 'status');
  if (status) add(w, 'status = ?', status);
  const rail = param(p, 'rail');
  if (rail) add(w, 'rail = ?', rail);
  const vendorId = param(p, 'vendorId');
  if (vendorId) add(w, 'vendorId = ?', vendorId);
  like(w, ['vendorName', 'vendorId'], param(p, 'q'));
  const spec = runId ? RUN_PAYOUTS : PAYOUTS;
  const r = idx.page<Payout & { runId: string }>('payouts', spec, 'uid', w, q, 'json, runId', (row) => ({ ...(JSON.parse(String(row.json)) as Payout), runId: String(row.runId) }));
  if (runId) r.items = r.items.map(({ runId: _r, ...x }) => x as Payout & { runId: string });
  return out(q, r);
}

export function listAudit(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams): Listed<AuditEntry> {
  const q = parsePageQuery(p, AUDIT, AUDIT_LEGACY_LIMIT);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  const w = where();
  const runId = param(p, 'runId');
  if (runId) add(w, 'runId = ?', runId);
  const actor = param(p, 'actor');
  if (actor) add(w, 'actor = ?', actor);
  const action = param(p, 'action');
  if (action) add(w, 'action = ?', action);
  const from = parseWhen(param(p, 'from'), false);
  if (from) add(w, 'at >= ?', from);
  const to = parseWhen(param(p, 'to'), true);
  if (to) add(w, 'at <= ?', to);
  like(w, ['detail', 'action', 'actor', 'runId'], param(p, 'q'));
  return out(q, idx.page<AuditEntry>('audit', AUDIT, 'uid', w, q, 'at, actor, action, runId, detail, hash', (r) => ({
    at: String(r.at), actor: String(r.actor), action: String(r.action), ...(r.runId ? { runId: String(r.runId) } : {}), detail: String(r.detail), ...(r.hash ? { hash: String(r.hash) } : {}),
  })));
}

export async function listVendorsPage(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams): Promise<Listed<Vendor>> {
  const q = parsePageQuery(p, VENDORS);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  await idx.syncVendors(ctx);
  const w = where();
  if (flag(p, 'flagged')) add(w, 'flagged = 1');
  const ids = idList(p, 'ids');
  if (ids) inList(w, 'id', ids);
  like(w, ['name', 'id'], param(p, 'q'));
  return out(q, idx.page<Vendor>('vendors', VENDORS, 'id', w, q));
}

export function listInboxPage(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams): Listed<InboxItem> {
  const q = parsePageQuery(p, INBOX);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  const w = where();
  const vendorId = param(p, 'vendorId');
  if (vendorId) add(w, 'vendorId = ?', vendorId);
  const vendors = idList(p, 'vendors');
  if (vendors) inList(w, 'vendorId', vendors);
  if (flag(p, 'flagged')) add(w, 'flagged = 1');
  like(w, ['subject', 'fromAddr'], param(p, 'q'));
  return out(q, idx.page<InboxItem>('inbox', INBOX, 'id', w, q));
}

export function listNoticesPage(ctx: WorkspaceCtx, live: Map<string, LiveRun>, p: URLSearchParams): Listed<Notice> {
  const q = parsePageQuery(p, NOTICES);
  const idx = getIndex(ctx);
  idx.sync(ctx, live);
  const w = where();
  const kind = param(p, 'kind');
  if (kind) add(w, 'kind = ?', kind);
  if (flag(p, 'unread')) add(w, 'read = 0');
  return out(q, idx.page<Notice>('notices', NOTICES, 'id', w, q));
}
