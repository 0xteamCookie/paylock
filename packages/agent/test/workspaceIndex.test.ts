import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateWorkspace, type Fixture } from '../../../scripts/lib/workspace-fixture.js';
import { startApi } from '../src/api.js';
import { makeCtx, type WorkspaceCtx } from '../src/workspace/ctx.js';
import { getIndex, reindex } from '../src/workspace/db.js';
import { expirePending, recordApprovalRequested, recordDecision, recordFirstSignature } from '../src/workspace/approvals.js';

interface Pg<T = Record<string, unknown>> { items: T[]; nextCursor: string | null; total: number }
let server: Server;
let base: string;
let tmp: string;
let fx: Fixture;
let ctx: WorkspaceCtx;
const SIZE = { runs: 40, audit: 800, vendors: 60 };

const get = async (p: string) => {
  const r = await fetch(base + p);
  return { status: r.status, body: (await r.json()) as never as Pg & Record<string, unknown> };
};
const page = async <T = Record<string, unknown>>(p: string) => (await get(p)).body as unknown as Pg<T>;

async function walk(p: string, key: string, limit = 7): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const r: Pg = await page(`${p}${p.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    seen.push(...r.items.map((i) => String(i[key])));
    cursor = r.nextCursor;
  } while (cursor);
  return seen;
}

function addRun(id: string, startedAt: string): void {
  const dir = path.join(fx.runsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ name: `Late ${id}`, trigger: 'manual', source: 's', model: 'm', startedAt }));
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-idx-'));
  fx = generateWorkspace(tmp, SIZE);
  const workspace = { loadCase: fx.loadCase, env: { PAYLOCK_INDEX_TTL_MS: '0', PAYLOCK_INDEX_WATCH_MS: '50' } as NodeJS.ProcessEnv };
  server = startApi(0, { auth: 'off', repoRoot: tmp, runsDir: fx.runsDir, dataDir: fx.dataDir, workspace });
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ctx = makeCtx({ repoRoot: tmp, runsDir: fx.runsDir, dataDir: fx.dataDir, env: workspace.env }, fx.loadCase);
}, 60_000);

afterAll(() => {
  ctx.state.index?.close();
  server.closeAllConnections();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('envelope and compatibility', () => {
  it('returns { items, nextCursor, total } once limit, cursor or format=page is given', async () => {
    const r = await page('/runs?limit=10');
    expect(r.items).toHaveLength(10);
    expect(r.total).toBe(SIZE.runs);
    expect(typeof r.nextCursor).toBe('string');
    expect(Object.keys(r).sort()).toEqual(['items', 'nextCursor', 'total']);
    const d = await page('/runs?format=page');
    expect(d.items).toHaveLength(SIZE.runs > 50 ? 50 : SIZE.runs);
    expect(d.nextCursor).toBeNull();
  });
  it('keeps the bare array when no paging parameter is sent, and with format=array', async () => {
    expect(Array.isArray((await get('/runs')).body)).toBe(true);
    expect(Array.isArray((await get('/vendors')).body)).toBe(true);
    const a = (await get('/runs?format=array&limit=3')).body as unknown as unknown[];
    expect(a).toHaveLength(3);
  });
  it('clamps limit to 200 and rejects bad input', async () => {
    expect((await page('/audit?limit=5000')).items.length).toBeLessThanOrEqual(200);
    expect((await get('/runs?limit=0')).status).toBe(400);
    expect((await get('/runs?limit=abc')).status).toBe(400);
    expect((await get('/runs?sort=cost')).status).toBe(400);
    expect((await get('/runs?cursor=zzz')).status).toBe(400);
    const c = (await page('/runs?limit=2')).nextCursor!;
    expect((await get(`/runs?limit=2&cursor=${c}&sort=name`)).status).toBe(400);
  });
  it('lists runs newest first and sorts by a whitelisted column', async () => {
    const r = await page<{ startedAt: string }>('/runs?limit=200');
    expect(r.items.map((i) => i.startedAt)).toEqual([...r.items.map((i) => i.startedAt)].sort().reverse());
    const n = await page<{ name: string }>('/runs?limit=200&sort=name');
    expect(n.items.map((i) => i.name)).toEqual([...n.items.map((i) => i.name)].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
  });
});

describe('cursor stability', () => {
  it('walks every row exactly once', async () => {
    const ids = await walk('/runs', 'id');
    expect(ids).toHaveLength(SIZE.runs);
    expect(new Set(ids).size).toBe(SIZE.runs);
    const audit = await walk('/audit', 'detail', 200);
    expect((await page('/audit?limit=1')).total).toBe(audit.length);
  });
  it('is not disturbed by rows inserted between pages', async () => {
    const first = await page<{ id: string }>('/runs?limit=10');
    addRun('20270101000000-late001', '2027-01-01T00:00:00.000Z');
    addRun('20270101000100-late002', '2027-01-01T00:01:00.000Z');
    const second = await page<{ id: string }>(`/runs?limit=10&cursor=${first.nextCursor}`);
    const again = await page<{ id: string }>('/runs?limit=10');
    expect(again.items[0]!.id).toBe('20270101000100-late002');
    expect(second.total).toBe(SIZE.runs + 2);
    const firstIds = new Set(first.items.map((i) => i.id));
    expect(second.items.some((i) => firstIds.has(i.id))).toBe(false);
    expect(second.items[0]!.id).toBe(fx.runIds[SIZE.runs - 11]);
  });
  it('works for descending and ascending sorts with ties', async () => {
    const asc = await walk('/vendors?sort=createdOn', 'id', 9);
    const desc = await walk('/vendors?sort=-createdOn', 'id', 9);
    expect(asc).toHaveLength(SIZE.vendors);
    expect(new Set(desc).size).toBe(SIZE.vendors);
    expect(desc).toEqual([...asc].reverse());
  });
});

describe('filters and totals', () => {
  it('filters runs by status, trigger and name', async () => {
    const all = await page<{ status: string; trigger: string; name: string }>('/runs?limit=200');
    const approved = all.items.filter((r) => r.status === 'approved').length;
    expect(approved).toBeGreaterThan(0);
    const a = await page<{ status: string }>('/runs?limit=5&status=approved');
    expect(a.total).toBe(approved);
    expect(a.items.every((r) => r.status === 'approved')).toBe(true);
    const t = await page<{ trigger: string }>('/runs?limit=200&trigger=schedule');
    expect(t.items.length).toBe(all.items.filter((r) => r.trigger === 'schedule').length);
    const q = await page<{ name: string }>('/runs?limit=50&q=run%2012');
    expect(q.items.length).toBeGreaterThan(0);
    expect(q.items.every((r) => /run 12/i.test(r.name))).toBe(true);
  });
  it('filters audit by runId, actor, action, dates and text', async () => {
    const run = fx.runIds[3]!;
    const byRun = await page<{ runId: string }>(`/audit?limit=200&runId=${run}`);
    expect(byRun.total).toBeGreaterThan(0);
    expect(byRun.items.every((e) => e.runId === run)).toBe(true);
    const actor = await page<{ actor: string }>('/audit?limit=200&actor=approver');
    expect(actor.items.every((e) => e.actor === 'approver')).toBe(true);
    const act = await page<{ action: string }>('/audit?limit=200&action=release_payments_approved');
    expect(act.total).toBeGreaterThan(0);
    const dated = await page<{ at: string }>('/audit?limit=200&from=2026-01-01&to=2026-01-01');
    expect(dated.items.length).toBeGreaterThan(0);
    expect(dated.items.every((e) => e.at.startsWith('2026-01-01'))).toBe(true);
    expect((await get('/audit?from=nope')).status).toBe(400);
    const q = await page<{ detail: string; action: string }>('/audit?limit=200&q=step_7');
    expect(q.items.every((e) => `${e.detail}${e.action}`.includes('step_7'))).toBe(true);
    expect(q.total).toBeGreaterThan(0);
  });
  it('filters payouts by status, rail and run', async () => {
    const all = await page<{ status: string; rail: string; runId: string }>('/payouts?limit=200');
    expect(all.total).toBeGreaterThan(0);
    const wise = await page<{ rail: string }>('/payouts?limit=200&rail=wise&status=paid');
    expect(wise.total).toBeGreaterThan(0);
    expect(wise.items.every((p) => p.rail === 'wise')).toBe(true);
    const run = all.items[0]!.runId;
    const byRun = await page<{ runId: string }>(`/payouts?limit=200&runId=${run}`);
    expect(byRun.items.every((p) => p.runId === run)).toBe(true);
    const scoped = await page<{ rowId: number }>(`/runs/${run}/payouts?limit=10`);
    expect(scoped.total).toBe(byRun.total);
    expect(scoped.items.map((p) => p.rowId)).toEqual([...scoped.items.map((p) => p.rowId)].sort((a, b) => a - b));
    expect((await get('/runs/nope-nope/payouts?limit=10')).status).toBe(404);
  });
  it('filters vendors by flagged and text; inbox by vendor and flagged', async () => {
    const f = await page<{ flags: unknown[] }>('/vendors?limit=200&flagged=true');
    expect(f.total).toBeGreaterThan(0);
    expect(f.total).toBeLessThan(SIZE.vendors);
    expect(f.items.every((v) => v.flags.length > 0)).toBe(true);
    const q = await page<{ name: string }>('/vendors?limit=200&q=gmbh');
    expect(q.items.every((v) => /gmbh/i.test(v.name))).toBe(true);
    const inbox = await page<{ action: string; vendorId: string }>('/inbox?limit=200&flagged=true');
    expect(inbox.total).toBe(100);
    expect(inbox.items.every((i) => i.action === 'vendor_flagged')).toBe(true);
    const byV = await page<{ vendorId: string }>('/inbox?limit=200&vendorId=V00003');
    expect(byV.total).toBeGreaterThan(0);
    expect(byV.items.every((i) => i.vendorId === 'V00003')).toBe(true);
    const unread = await page<{ read: boolean }>('/notifications?limit=200&unread=true');
    expect(unread.items.every((n) => !n.read)).toBe(true);
    expect(unread.total).toBe(250);
  });
});

describe('index upkeep and reindex', () => {
  it('picks up a change another process made to a run folder', async () => {
    const run = fx.runIds[7]!;
    const before = (await page('/audit?limit=1&runId=' + run)).total;
    const f = path.join(fx.runsDir, run, 'audit.json');
    const a = JSON.parse(fs.readFileSync(f, 'utf8'));
    a.events.push({ at: '2026-12-31T00:00:00.000Z', kind: 'late_event' });
    fs.writeFileSync(f, JSON.stringify(a));
    expect((await page('/audit?limit=1&runId=' + run)).total).toBe(before + 1);
  });
  it('rebuilds the same index from the files', async () => {
    const snap = async () => ({ runs: (await page('/runs?limit=1')).total, audit: (await page('/audit?limit=1')).total, payouts: (await page('/payouts?limit=1')).total, vendors: (await page('/vendors?limit=1')).total });
    const before = await snap();
    const idx = getIndex(ctx);
    idx.db.exec('DELETE FROM runs; DELETE FROM audit; DELETE FROM payouts;');
    const counts = await reindex(ctx);
    expect(counts.runs).toBe(before.runs);
    expect(counts.audit).toBe(before.audit);
    expect(counts.payouts).toBe(before.payouts);
    expect(counts.vendors).toBe(before.vendors);
    expect(await snap()).toEqual(before);
  });
  it('rebuilds from nothing when workspace.db does not exist', async () => {
    const before = (await page('/runs?limit=1')).total;
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-idx-copy-'));
    for (const f of fs.readdirSync(fx.dataDir)) if (!f.startsWith('workspace.db')) fs.copyFileSync(path.join(fx.dataDir, f), path.join(copy, f));
    const fresh = makeCtx({ repoRoot: tmp, runsDir: fx.runsDir, dataDir: copy, env: ctx.env }, fx.loadCase);
    const counts = await reindex(fresh);
    fresh.state.index?.close();
    fs.rmSync(copy, { recursive: true, force: true });
    expect(counts.runs).toBe(before);
    expect(counts.vendors).toBe(SIZE.vendors);
  });
});

describe('approvals', () => {
  const req = (n: number, args: Record<string, unknown> = {}) => ({ runId: fx.runIds[10]!, toolCallId: `tc${n}`, name: 'release_payments', args: { decisionsHash: 'h1', ...args } });
  it('lists pending requests, then done ones once decided', async () => {
    recordApprovalRequested(ctx, req(1));
    recordApprovalRequested(ctx, req(2, { dualApproval: true }));
    const pend = await page<{ toolCallId: string; status: string; hash: string; summary: string }>('/approvals?limit=50&status=pending');
    expect(pend.total).toBe(2);
    expect(pend.items.map((p) => p.toolCallId).sort()).toEqual(['tc1', 'tc2']);
    expect(pend.items[0]!.hash).toBe('h1');
    recordFirstSignature(ctx, fx.runIds[10]!, 'tc2', { name: 'Asha', email: 'a@x.test' });
    const two = (await page<{ toolCallId: string; needsSecond: boolean; firstSigner?: { name: string } }>('/approvals?limit=50&status=pending')).items.find((p) => p.toolCallId === 'tc2')!;
    expect(two.needsSecond).toBe(true);
    expect(two.firstSigner?.name).toBe('Asha');
    recordDecision(ctx, fx.runIds[10]!, 'tc1', 'approved', 'Asha');
    expect((await page('/approvals?limit=50&status=pending')).total).toBe(1);
    const done = await page<{ outcome: string; decidedBy: string }>('/approvals?limit=50&status=done');
    expect(done.items[0]).toMatchObject({ outcome: 'approved', decidedBy: 'Asha' });
    expect((await get('/approvals?limit=5&status=maybe')).status).toBe(400);
  });
  it('describes each release card by its own payments', async () => {
    const pay = (rowId: number, currency: string, amount: string) => ({ rowId, vendor: 'V', currency, amount, account: 'XXXX1234' });
    recordApprovalRequested(ctx, req(3, { dualApproval: true, payments: [pay(2, 'EUR', '12,350.00')] }));
    recordApprovalRequested(ctx, req(4, { payments: [pay(1, 'USD', '7,250.00'), pay(4, 'GBP', '8,420.00'), pay(6, 'GBP', '2,175.00')] }));
    const items = (await page<{ toolCallId: string; summary: string; totals: { amount: number; currency: string }[] }>('/approvals?limit=50&status=pending')).items;
    const three = items.find((a) => a.toolCallId === 'tc3')!;
    const four = items.find((a) => a.toolCallId === 'tc4')!;
    expect(three.summary).toMatch(/^Release 1 of \d+ payments, needs two signers\.$/);
    expect(three.totals).toEqual([{ amount: 1235000, currency: 'EUR' }]);
    expect(four.summary).toMatch(/^Release 3 of \d+ payments\.$/);
    expect(four.totals).toEqual([{ amount: 725000, currency: 'USD' }, { amount: 1059500, currency: 'GBP' }]);
    expirePending(ctx, fx.runIds[10]!);
  });
  it('expires requests nobody can answer any more', async () => {
    expirePending(ctx);
    expect((await page('/approvals?limit=50&status=pending')).total).toBe(0);
    expect((await page<{ outcome: string }>('/approvals?status=done&limit=10')).items.some((a) => a.outcome === 'expired')).toBe(true);
  });
});

describe('GET /events', () => {
  it('streams hello, then list invalidations when data changes', async () => {
    const ac = new AbortController();
    const res = await fetch(`${base}/events`, { signal: ac.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const until = async (needle: string) => {
      const end = Date.now() + 5000;
      while (!text.includes(needle) && Date.now() < end) {
        const { value, done } = await reader.read();
        if (done) break;
        text += dec.decode(value);
      }
    };
    await until('hello');
    expect(text).toContain('"type":"hello"');
    addRun('20270102000000-late003', '2027-01-02T00:00:00.000Z');
    await until('runs.changed');
    expect(text).toContain('"type":"runs.changed"');
    ac.abort();
  });
});

describe('by-id scoping for the run review', () => {
  it('GET /runs/:id returns one summary shaped like a list item, 404 when unknown', async () => {
    const id = fx.runIds[3]!;
    const one = await get(`/runs/${id}`);
    expect(one.status).toBe(200);
    const listed = (await page<{ id: string }>('/runs?limit=200')).items.find((r) => r.id === id);
    expect(one.body).toEqual(listed);
    expect((await get('/runs/20200101000000-nope00')).status).toBe(404);
    expect((await get('/runs/..%2Fetc')).status).toBe(404);
  });
  it('filters /vendors by ids and keeps the old behaviour without it', async () => {
    const [a, b] = fx.vendorIds;
    const r = await page<{ id: string }>(`/vendors?limit=50&ids=${a},${b},V99999`);
    expect(r.items.map((v) => v.id).sort()).toEqual([a, b].sort());
    expect(r.total).toBe(2);
    expect((await page('/vendors?limit=1')).total).toBe(SIZE.vendors);
  });
  it('filters /inbox by vendors', async () => {
    const r = await page<{ vendorId: string }>('/inbox?limit=200&vendors=V00001,V00002');
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((m) => ['V00001', 'V00002'].includes(m.vendorId))).toBe(true);
    expect((await page('/inbox?limit=1')).total).toBe(500);
  });
  it('caps an id filter at 200 ids', async () => {
    const many = Array.from({ length: 201 }, (_, i) => `V${i}`).join(',');
    expect((await get(`/vendors?ids=${many}`)).status).toBe(400);
    expect((await get(`/inbox?vendors=${many}`)).status).toBe(400);
  });
});
