import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCase, runChecks } from '../../core/src/index.js';
import { appendAudit } from '../../mcp/src/audit.js';
import { Store } from '../../mcp/src/store.js';
import { applyWorkspaceOverlay, effectiveEnv } from '../../mcp/src/workspaceData.js';
import { fixtureCase } from '../../mcp/test/helpers.js';
import { startApi } from '../src/api.js';
import { REPO_ROOT } from '../src/env.js';
import { makeCtx, type WorkspaceCtx } from '../src/workspace/ctx.js';
import { pollInbox } from '../src/workspace/inbox.js';
import { notify } from '../src/workspace/notify.js';

let server: Server;
let base: string;
let tmp: string;
let runsDir: string;
let dataDir: string;
const RUN = '20261214120000-abc123';
const RUN2 = '20261215090000-def456';
const sent: { to: string[]; subject: string; text: string }[] = [];
const slack: string[] = [];

const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (u.startsWith('https://hooks.example/')) {
    slack.push(String(init?.body));
    return new Response('ok');
  }
  return new Response('{}', { status: 503 });
}) as typeof fetch;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-ws-'));
  runsDir = path.join(tmp, '.runs');
  dataDir = path.join(tmp, 'data');

  // Run 1: decisions written, release approved, one payout paid and one failed.
  const dir1 = path.join(runsDir, RUN);
  fs.mkdirSync(dir1, { recursive: true });
  fs.writeFileSync(path.join(dir1, 'meta.json'), JSON.stringify({ name: 'Supplier run · 14 Dec', trigger: 'upload', source: 'samples/global-run', model: 'sonnet', startedAt: '2026-12-14T12:00:00.000Z', finishedAt: '2026-12-14T12:05:00.000Z', costUsd: 0.42 }));
  const mk = (rowId: number, decision: string, ccy: string, amt: number) => ({ rowId, vendorId: `V${rowId}`, decision, requestedAmount: amt, payableAmount: decision === 'HOLD' ? 0 : amt, currency: ccy, hits: [], flags: [], needsDualApproval: false });
  fs.writeFileSync(path.join(dir1, 'decisions.json'), JSON.stringify({ runId: RUN, writtenAt: '2026-12-14T12:03:00Z', result: { decisions: [mk(1, 'RELEASE', 'INR', 100000), mk(2, 'ADJUST', 'INR', 200000), mk(3, 'HOLD', 'GBP', 300000)] }, overrides: [], rejectedFindings: [] }));
  const store = new Store(RUN, runsDir);
  store.setCase(fixtureCase(tmp));
  store.addPayout({ runId: RUN, rowId: 1, vendorId: 'V1', amount: 100000, currency: 'INR', payoutId: 'P1', status: 'SUCCESS', provider: 'mock', at: '2026-12-14T12:04:00Z' });
  store.addPayout({ runId: RUN, rowId: 2, vendorId: 'V2', amount: 200000, currency: 'INR', payoutId: '', status: 'FAILED', provider: 'mock', detail: 'ACCOUNT_NOT_VERIFIED', at: '2026-12-14T12:04:01Z' });
  store.db.close();
  appendAudit(dir1, RUN, 'events', { kind: 'case_loaded', caseDir: path.join(REPO_ROOT, 'samples/global-run') });
  appendAudit(dir1, RUN, 'decisions', { rows: [{ rowId: 1, decision: 'RELEASE' }, { rowId: 3, decision: 'HOLD' }] });
  appendAudit(dir1, RUN, 'payouts', { rowId: 1, vendorId: 'V1', amount: 100000, currency: 'INR', status: 'SUCCESS', provider: 'mock' });
  appendAudit(dir1, RUN, 'payouts', { rowId: 2, vendorId: 'V2', amount: 200000, currency: 'INR', status: 'FAILED', provider: 'mock', detail: 'ACCOUNT_NOT_VERIFIED' });
  appendAudit(dir1, RUN, 'approvals', { tool: 'release_payments', outcome: 'approved', approverNote: null });

  // Run 2: watchdog finalised, nothing released.
  const dir2 = path.join(runsDir, RUN2);
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, 'decisions.json'), JSON.stringify({ runId: RUN2, finalisedBy: 'watchdog', writtenAt: '2026-12-15T09:06:00Z', result: { decisions: [mk(1, 'HOLD', 'EUR', 5000)] }, overrides: [], rejectedFindings: [] }));
  appendAudit(dir2, RUN2, 'decisions', { finalisedBy: 'watchdog', rows: [{ rowId: 1, decision: 'HOLD' }] });

  server = startApi(0, {
    auth: 'off', repoRoot: REPO_ROOT, runsDir, dataDir,
    workspace: {
      fetch: fakeFetch,
      sendMail: async (m) => void sent.push(m),
      env: { PAYLOCK_PUBLIC_URL: 'http://app.test', SLACK_WEBHOOK_URL: 'https://hooks.example/x' },
    },
  });
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = async <T>(p: string) => (await fetch(base + p)).json() as Promise<T>;
const put = (body: unknown) => fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('runs', () => {
  it('lists runs newest first with status, counts and money', async () => {
    const runs = await get<any[]>('/runs');
    expect(runs.map((r) => r.id)).toEqual([RUN2, RUN]);
    const r1 = runs[1];
    expect(r1).toMatchObject({ name: 'Supplier run · 14 Dec', status: 'approved', trigger: 'upload', payments: 3, counts: { release: 1, adjust: 1, hold: 1 }, model: 'sonnet', costUsd: 0.42, durationMs: 300000, source: 'samples/global-run' });
    expect(r1.totals).toEqual([{ amount: 300000, currency: 'INR' }]);
    expect(r1.held).toEqual([{ amount: 300000, currency: 'GBP' }]);
    expect(runs[0]).toMatchObject({ status: 'finalised_by_watchdog', name: expect.stringMatching(/^Supplier run · \d{1,2} [A-Z][a-z]{2}$/) });
    expect((await get<any[]>('/runs?status=approved')).map((r) => r.id)).toEqual([RUN]);
  });

  it('lists payouts per run and across runs', async () => {
    const p = await get<any[]>(`/runs/${RUN}/payouts`);
    expect(p).toEqual([
      expect.objectContaining({ rowId: 1, vendorName: 'Vendor V1 Pvt Ltd', rail: 'mock', reference: `${RUN}-1`, status: 'paid', providerId: 'P1', amount: { amount: 100000, currency: 'INR' } }),
      expect.objectContaining({ rowId: 2, status: 'failed', reason: 'ACCOUNT_NOT_VERIFIED' }),
    ]);
    expect((await get<any[]>('/payouts')).map((x) => x.runId)).toEqual([RUN, RUN]);
    expect((await fetch(`${base}/runs/nope-nope-1/payouts`)).status).toBe(404);
  });

  it('builds the audit trail from the run folders and filters it', async () => {
    const all = await get<any[]>('/audit');
    expect(all.map((e) => e.action)).toEqual(expect.arrayContaining(['decisions_written', 'release_payments_approved', 'payout_paid', 'payout_failed', 'case_loaded']));
    expect(all.find((e) => e.runId === RUN && e.action === 'decisions_written').hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await get<any[]>(`/audit?runId=${RUN2}`)).every((e) => e.runId === RUN2)).toBe(true);
    expect((await get<any[]>('/audit?actor=watchdog')).map((e) => e.action)).toEqual(['decisions_written']);
  });
});

describe('POST /runs validation', () => {
  const post = (b: unknown) => fetch(`${base}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  it('rejects a bad name or trigger before starting anything', async () => {
    expect((await post({ caseDir: 'samples/global-run', name: '   ' })).status).toBe(400);
    expect((await post({ caseDir: 'samples/global-run', name: 'x'.repeat(81) })).status).toBe(400);
    expect((await post({ caseDir: 'samples/global-run', trigger: 'carrier-pigeon' })).status).toBe(400);
  });
});

describe('workspace, vendors and settings', () => {
  it('reports the workspace with real connections', async () => {
    const w = await get<any>('/workspace');
    expect(w).toMatchObject({ name: 'Paylock workspace', demo: false, homeCountry: expect.any(String) });
    expect(w.connections.find((c: any) => c.kind === 'mailbox')).toMatchObject({ provider: 'forward', status: 'error' });
    expect(w.connections.find((c: any) => c.kind === 'accounting')).toMatchObject({ provider: 'files', status: 'connected', detail: 'samples/global-run' });
  });

  it('serves the vendor master with derived flags and last paid', async () => {
    const v = await get<any[]>('/vendors');
    const harlow = v.find((x) => x.id === 'V101');
    expect(harlow).toMatchObject({ name: 'Harlow & Finch Packaging Ltd', country: 'GB', currency: 'GBP', bankMasked: '•••• 6819', bankVerifiedOn: '2026-02-12' });
    expect(harlow.flags).toEqual([]);
  });

  it('persists settings, merges partial updates and rejects bad input', async () => {
    const before = await get<any>('/settings');
    expect(before.railsByCurrency).toEqual({ INR: 'mock', GBP: 'mock', EUR: 'mock', USD: 'mock' });
    expect(before.notify).toEqual({ email: [], slack: false, inApp: true });
    expect(JSON.stringify(before)).not.toMatch(/key|secret|token/i);

    const r = await put({ watchdogSeconds: 90, dualApprovalLimit: { GBP: 1_000_000 }, notify: { email: ['cfo@example.com'], slack: true } });
    expect(r.status).toBe(200);
    const after = await get<any>('/settings');
    expect(after.watchdogSeconds).toBe(90);
    expect(after.dualApprovalLimit.GBP).toBe(1_000_000);
    expect(after.dualApprovalLimit.EUR).toBe(before.dualApprovalLimit.EUR);
    expect(after.notify).toEqual({ email: ['cfo@example.com'], slack: true, inApp: true });
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'))).toEqual({ watchdogSeconds: 90, dualApprovalLimit: { GBP: 1_000_000 }, notify: { email: ['cfo@example.com'], slack: true } });

    await put({ railsByCurrency: { GBP: 'wise' } });
    expect((await get<any>('/settings')).railsByCurrency.GBP).toBe('wise');
    expect((await get<any>('/settings')).watchdogSeconds).toBe(90);

    expect((await put({ railsByCurrency: { GBP: 'cashfree' } })).status).toBe(400);
    expect((await put({ watchdogSeconds: -1 })).status).toBe(400);
    expect((await put({ nope: 1 })).status).toBe(400);
    expect((await put({ schedule: { cron: '0 9 * * 1', source: '../etc' } })).status).toBe(400);
  });

  it('feeds settings into the MCP side: payout rails, limits and packs', () => {
    expect(effectiveEnv(dataDir, {}).PAYLOCK_BANK_GBP).toBe('wise');
    const input = applyWorkspaceOverlay(fixtureCase(tmp), dataDir);
    expect(input.policy.currencyLimits.dualApprovalLimit?.GBP).toBe(1_000_000);
  });
});

describe('notifications', () => {
  it('writes in-app, email and slack notices once, and marks them read', async () => {
    const ctx = makeCtx({ repoRoot: REPO_ROOT, runsDir, dataDir, env: { PAYLOCK_PUBLIC_URL: 'http://app.test', SLACK_WEBHOOK_URL: 'https://hooks.example/x' }, fetch: fakeFetch, sendMail: async (m) => void sent.push(m) }, async () => {
      throw new Error('unused');
    });
    const n = await notify(ctx, { kind: 'run_ready', runId: RUN, key: 'k1', title: 'Supplier run · 14 Dec is ready to sign', body: 'Supplier run · 14 Dec: 3 payments, 1 held. Review and sign: http://app.test/runs/x' });
    expect(n?.channels).toEqual(['in_app', 'email', 'slack']);
    expect(sent.at(-1)).toMatchObject({ to: ['cfo@example.com'], text: expect.stringContaining('Review and sign: http://app.test') });
    expect(slack).toHaveLength(1);
    expect(await notify(ctx, { kind: 'run_ready', key: 'k1', title: 't', body: 'b' })).toBeUndefined();

    const list = await get<any[]>('/notifications');
    expect(list).toHaveLength(1);
    expect(list[0].read).toBe(false);
    expect(list[0]).not.toHaveProperty('key');
    const r = await fetch(`${base}/notifications/${list[0].id}/read`, { method: 'POST' });
    expect((await r.json() as any).read).toBe(true);
    expect((await get<any[]>('/notifications'))[0].read).toBe(true);
    expect((await fetch(`${base}/notifications/zzz/read`, { method: 'POST' })).status).toBe(404);
  });
});

describe('forwarding inbox and vendor flags', () => {
  let ctx: WorkspaceCtx;
  let dir: string;
  const mails: Record<string, any> = {
    m1: { ID: 'm1', From: { Name: 'Sam', Address: 'accounts@harlowfinch.example' }, To: [{ Address: 'ap@inbox.paylock.local' }], Subject: 'Payment date?', Created: '2026-12-14T10:00:00Z', Text: 'Could you let us know when INV-20417 will be paid?' },
    m2: { ID: 'm2', From: { Name: 'Martin', Address: 'billing@brennho1t.example' }, To: [{ Address: 'ap@inbox.paylock.local' }], Subject: 'New bank account', Created: '2026-12-14T11:00:00Z', Text: 'We have changed our bank details. Please pay to the new account today.' },
    m3: { ID: 'm3', From: { Name: 'Harlow', Address: 'accounts@harlowfinch.example' }, To: [{ Address: 'ap@inbox.paylock.local' }], Subject: 'Updated bank details', Created: '2026-12-14T12:00:00Z', Text: 'Please note our bank details have changed: use the new bank account below.' },
    other: { ID: 'other', From: { Address: 'x@y.example' }, To: [{ Address: 'someone@else.example' }], Subject: 'Not for us', Created: '2026-12-14T09:00:00Z', Text: 'hi' },
  };
  const mailpit = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith('/api/v1/messages?limit=100')) return Response.json({ messages: Object.values(mails).map(({ Text: _t, ...m }) => m) });
    const msg = /\/api\/v1\/message\/([^/]+)(\/headers)?$/.exec(u);
    if (msg && mails[msg[1]!]) return Response.json(msg[2] ? {} : mails[msg[1]!]);
    return new Response('', { status: 404 });
  }) as typeof fetch;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-inbox-'));
    ctx = makeCtx({ repoRoot: REPO_ROOT, runsDir: path.join(dir, '.runs'), dataDir: dir, env: { PAYLOCK_PUBLIC_URL: 'http://app.test' }, fetch: mailpit, sendMail: async () => {} }, (d) => loadCase(d));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads only mail addressed to the forwarding address, flags look-alike and bank-change senders, and is idempotent', async () => {
    const r = await pollInbox(ctx);
    expect(r).toMatchObject({ fetched: 3, processed: 3, flagged: 3 });
    const items = JSON.parse(fs.readFileSync(path.join(dir, 'inbox.json'), 'utf8')) as any[];
    expect(items.find((i) => i.id === 'm1')).toMatchObject({ vendorId: 'V101', action: 'none', signals: [] });
    expect(items.find((i) => i.id === 'm2')).toMatchObject({ vendorId: 'V102', action: 'vendor_flagged', signals: expect.arrayContaining(['LOOKALIKE_DOMAIN', 'BANK_CHANGE_LANGUAGE']) });
    expect(items.find((i) => i.id === 'm3')).toMatchObject({ vendorId: 'V101', action: 'vendor_flagged', signals: expect.arrayContaining(['BANK_CHANGE_LANGUAGE']) });
    const flags = JSON.parse(fs.readFileSync(path.join(dir, 'vendor-flags.json'), 'utf8')) as any[];
    expect(flags.map((f) => `${f.vendorId}:${f.code}`).sort()).toEqual(['V101:BANK_CHANGE_REQUESTED', 'V102:BANK_CHANGE_REQUESTED', 'V102:LOOKALIKE_SENDER']);
    const notes = JSON.parse(fs.readFileSync(path.join(dir, 'notifications.json'), 'utf8')) as any[];
    expect(notes.every((n) => n.kind === 'vendor_flagged' && n.channels.includes('in_app'))).toBe(true);
    expect(notes.length).toBe(3);

    expect(await pollInbox(ctx)).toMatchObject({ fetched: 0, processed: 0 });
  });

  it('survives Mailpit being down', async () => {
    const down = { ...ctx, fetch: (async () => { throw new Error('refused'); }) as typeof fetch };
    expect((await pollInbox(down)).error).toMatch(/refused/);
  });

  it('holds a flagged vendor in the next run', async () => {
    const input = applyWorkspaceOverlay(await loadCase(path.join(REPO_ROOT, 'samples/global-run')), dir);
    expect(input.vendorFlags?.length).toBe(3);
    const base = runChecks({ ...input, vendorFlags: [] }, { findings: [], extractions: [] });
    const flagged = runChecks(input, { findings: [], extractions: [] });
    const row = (res: typeof base, vendorId: string) => res.decisions.find((d) => d.vendorId === vendorId)!;
    expect(row(base, 'V101').decision).not.toBe('HOLD');
    expect(row(flagged, 'V101')).toMatchObject({ decision: 'HOLD', primaryReason: 'UNVERIFIED_BANK_CHANGE' });
    expect(row(flagged, 'V102')).toMatchObject({ decision: 'HOLD' });
    expect(row(flagged, 'V103').decision).toBe(row(base, 'V103').decision);
  });

  it('lets a later bank verification clear the bank-change hold', async () => {
    const input = applyWorkspaceOverlay(await loadCase(path.join(REPO_ROOT, 'samples/global-run')), dir);
    const verified = { ...input, vendors: input.vendors.map((v) => (v.vendorId === 'V101' ? { ...v, bankVerifiedOn: '2026-12-20' } : v)) };
    const d = runChecks(verified, { findings: [], extractions: [] }).decisions.find((x) => x.vendorId === 'V101')!;
    expect(d.hits.some((h) => h.code === 'UNVERIFIED_BANK_CHANGE')).toBe(false);
  });

  it('shows the flags on /vendors', async () => {
    const api = startApi(0, { auth: 'off', repoRoot: REPO_ROOT, runsDir: path.join(dir, '.runs'), dataDir: dir, workspace: { fetch: mailpit } });
    await new Promise((r) => api.once('listening', r));
    const b = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const vendors = (await (await fetch(`${b}/vendors`)).json()) as any[];
    expect(vendors.find((v) => v.id === 'V101').flags.map((f: any) => f.code)).toContain('BANK_CHANGE_REQUESTED');
    const inbox = (await (await fetch(`${b}/inbox`)).json()) as any[];
    expect(inbox.map((i) => i.id)).toEqual(['m3', 'm2', 'm1']);
    api.close();
  });
});

describe('identity, workspace name and the runs dir', () => {
  it('serves /me from PAYLOCK_DEV_USER_* with a default', async () => {
    expect(await get<any>('/me')).toEqual({ id: 'dev-user', name: 'Workspace owner', email: '', role: 'owner', workspace: expect.any(String) });
    const d = fs.mkdtempSync(path.join(tmp, 'me-'));
    const api = startApi(0, { auth: 'off', repoRoot: REPO_ROOT, dataDir: d, workspace: { env: { PAYLOCK_DEV_USER_NAME: 'Asha Rao', PAYLOCK_DEV_USER_EMAIL: 'asha@example.com', PAYLOCK_DEV_USER_ROLE: 'approver' } } });
    await new Promise((r) => api.once('listening', r));
    const b = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    expect(await (await fetch(`${b}/me`)).json()).toEqual({ id: 'dev-user', name: 'Asha Rao', email: 'asha@example.com', role: 'approver', workspace: expect.any(String) });
    api.close();
  });

  it('takes the workspace name and demo flag from settings', async () => {
    expect((await put({ workspaceName: '  Acme   Ltd ' })).status).toBe(200);
    expect(await get<any>('/workspace')).toMatchObject({ name: 'Acme Ltd', demo: false });
    expect((await put({ demo: true })).status).toBe(200);
    expect((await get<any>('/workspace')).demo).toBe(true);
    expect((await put({ workspaceName: '' })).status).toBe(400);
    expect((await put({ demo: 'yes' })).status).toBe(400);
    await put({ demo: false });
  });

  it('keeps workspace runs in <data dir>/runs, apart from PAYLOCK_RUNS_DIR', async () => {
    const d = fs.mkdtempSync(path.join(tmp, 'ws-'));
    const other = fs.mkdtempSync(path.join(tmp, 'eval-'));
    fs.mkdirSync(path.join(other, '20261201000000-eval01'));
    fs.mkdirSync(path.join(d, 'runs', '20261202000000-ws0001'), { recursive: true });
    const saved = process.env.PAYLOCK_RUNS_DIR;
    process.env.PAYLOCK_RUNS_DIR = other;
    const api = startApi(0, { auth: 'off', repoRoot: REPO_ROOT, dataDir: d });
    await new Promise((r) => api.once('listening', r));
    try {
      const b = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
      expect(((await (await fetch(`${b}/runs`)).json()) as any[]).map((r) => r.id)).toEqual(['20261202000000-ws0001']);
    } finally {
      api.close();
      if (saved === undefined) delete process.env.PAYLOCK_RUNS_DIR; else process.env.PAYLOCK_RUNS_DIR = saved;
    }
  });
});
