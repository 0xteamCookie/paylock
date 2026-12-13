import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parkApproval, startApi } from '../src/api.js';
import { REPO_ROOT } from '../src/env.js';
import { sendMail, type OutMail } from '../../mcp/src/transport.js';

let server: Server;
let base: string;
let tmp: string;
let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
const sent: OutMail[] = [];
const ORIGIN = 'http://paylock.test';

beforeAll(async () => {
  process.env.TF_HOST = 'http://127.0.0.1:1';
  process.env.TF_API_KEY = 'x';
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-auth-'));
  server = startApi(0, {
    repoRoot: REPO_ROOT, runsDir: path.join(tmp, '.runs'), dataDir: tmp,
    workspace: { env: { PAYLOCK_PUBLIC_URL: ORIGIN } },
    auth: { sendMail: async (m) => void sent.push(m), now: () => clock, otpPerMinute: 1000 },
  });
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const post = (p: string, body: unknown, cookie = '') =>
  fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const api = (p: string, cookie: string, init: RequestInit = {}) =>
  fetch(base + p, { ...init, headers: { 'content-type': 'application/json', origin: ORIGIN, cookie, ...init.headers } });

async function requestCode(email: string): Promise<{ status: number; body: any }> {
  const r = await post('/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const lastCode = (email: string): string => /code is (\d{6})/.exec([...sent].reverse().find((m) => m.to === email)?.text ?? '')?.[1] ?? '';

async function signIn(email: string): Promise<string> {
  const asked = await requestCode(email);
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  const r = await post('/auth/sign-in/email-otp', { email, otp: lastCode(email) });
  expect(r.status).toBe(200);
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

describe('sign-in codes', () => {
  it('sends a 6-digit code through the transport, exempt from the recipient guard', async () => {
    const r = await requestCode('olivia@acme-real.com');
    expect(r.status).toBe(200);
    const m = sent.at(-1)!;
    expect(m.to).toBe('olivia@acme-real.com');
    expect(m.bypassGuard).toBe(true);
    expect(lastCode('olivia@acme-real.com')).toMatch(/^\d{6}$/);
    expect(m.text).toContain('10 minutes');
  });

  it('the real transport delivers a guard-exempt code to a domain outside PAYLOCK_MAIL_ALLOW_DOMAINS', async () => {
    const calls: { to: string[] }[] = [];
    const fetchMock = (async (_u: unknown, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return Response.json({ id: 'm1' }); }) as typeof fetch;
    const env = { RESEND_API_KEY: 'k', PAYLOCK_MAIL_ALLOW_DOMAINS: 'example.com' };
    await sendMail({ to: 'a@elsewhere.io', subject: 's', text: 't', bypassGuard: true }, { env, fetch: fetchMock });
    await sendMail({ to: 'b@elsewhere.io', subject: 's', text: 't' }, { env, fetch: fetchMock });
    expect(calls[0]!.to).toEqual(['a@elsewhere.io']);
    expect(calls).toHaveLength(1);
  });

  it('rejects a wrong code', async () => {
    await requestCode('olivia@acme-real.com');
    const r = await post('/auth/sign-in/email-otp', { email: 'olivia@acme-real.com', otp: '000000' });
    expect(r.status).toBe(400);
  });

  it('holds a second request for the same email for 60 seconds', async () => {
    const first = await requestCode('cool@acme-real.com');
    expect(first.status).toBe(200);
    const second = await requestCode('cool@acme-real.com');
    expect(second.status).toBe(429);
    expect(second.body.message).toMatch(/Wait \d+ seconds/);
    clock += 61_000;
    expect((await requestCode('cool@acme-real.com')).status).toBe(200);
  });
});

describe('built-in rate limit', () => {
  it('answers 429 after too many code requests from one address', async () => {
    const d = fs.mkdtempSync(path.join(tmp, 'rl-'));
    const s = startApi(0, { repoRoot: REPO_ROOT, dataDir: d, workspace: { env: { PAYLOCK_PUBLIC_URL: ORIGIN } }, auth: { sendMail: async () => {}, otpPerMinute: 2 } });
    await new Promise((r) => s.once('listening', r));
    const b = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const ask = (email: string) => fetch(`${b}/auth/email-otp/send-verification-otp`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '10.9.9.9' }, body: JSON.stringify({ email, type: 'sign-in' }) });
    const codes = [];
    for (const e of ['a@x.com', 'b@x.com', 'c@x.com']) codes.push((await ask(e)).status);
    s.close();
    expect(codes).toEqual([200, 200, 429]);
  });
});

describe('API access, owner, invites and roles', () => {
  it('answers 401 without a session, but not on /health or /auth', async () => {
    for (const p of ['/me', '/runs', '/settings', '/models', '/people', '/connect/xero/status', '/cases']) {
      expect((await fetch(base + p)).status, p).toBe(401);
    }
    expect((await fetch(base + '/health')).status).not.toBe(401);
    expect((await fetch(base + '/auth/ok')).status).toBe(200);
  });

  let owner = '';
  let approver1 = '';
  let approver2 = '';
  let clerk = '';

  it('makes the first person to sign in the owner', async () => {
    owner = await signIn('owner@acme-real.com');
    const me = await (await api('/me', owner)).json() as any;
    expect(me).toMatchObject({ email: 'owner@acme-real.com', role: 'owner' });
    expect(me.id).toBeTruthy();
    expect(me).toHaveProperty('name');
    expect(me).toHaveProperty('workspace');
  });

  it('is invite-only after that', async () => {
    const r = await requestCode('stranger@acme-real.com');
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Ask your workspace owner for an invite.');
  });

  it('lets the owner invite, and the invited person sign in with their role', async () => {
    for (const [email, role] of [['ann@acme-real.com', 'approver'], ['bob@acme-real.com', 'approver'], ['cat@acme-real.com', 'clerk']]) {
      const r = await api('/people', owner, { method: 'POST', body: JSON.stringify({ email, role }) });
      expect(r.status).toBe(200);
    }
    approver1 = await signIn('ann@acme-real.com');
    approver2 = await signIn('bob@acme-real.com');
    clerk = await signIn('cat@acme-real.com');
    expect((await (await api('/me', clerk)).json() as any).role).toBe('clerk');
    const list = await (await api('/people', owner)).json() as any[];
    expect(list.map((p) => [p.email, p.role, p.status])).toEqual(expect.arrayContaining([['owner@acme-real.com', 'owner', 'active'], ['cat@acme-real.com', 'clerk', 'active']]));
  });

  it('only the owner manages people, and the last owner stays', async () => {
    expect((await api('/people', clerk, { method: 'POST', body: JSON.stringify({ email: 'x@acme-real.com', role: 'clerk' }) })).status).toBe(403);
    expect((await api('/people', approver1, { method: 'PUT', body: JSON.stringify({ email: 'cat@acme-real.com', role: 'owner' }) })).status).toBe(403);
    expect((await api('/people', owner, { method: 'PUT', body: JSON.stringify({ email: 'owner@acme-real.com', role: 'clerk' }) })).status).toBe(400);
    expect((await api('/people?email=owner%40acme-real.com', owner, { method: 'DELETE' })).status).toBe(400);
  });

  it('settings changes need an owner or approver', async () => {
    expect((await api('/settings', clerk, { method: 'PUT', body: JSON.stringify({ watchdogSeconds: 120 }) })).status).toBe(403);
  });

  it('removing a person ends their access', async () => {
    const tmpUser = 'tmp@acme-real.com';
    await api('/people', owner, { method: 'POST', body: JSON.stringify({ email: tmpUser, role: 'clerk' }) });
    const c = await signIn(tmpUser);
    expect((await api('/me', c)).status).toBe(200);
    expect((await api(`/people?email=${encodeURIComponent(tmpUser)}`, owner, { method: 'DELETE' })).status).toBe(200);
    expect((await api('/me', c)).status).toBe(401);
    expect((await requestCode(tmpUser)).status).toBe(403);
  });

  const card = (extra: Record<string, unknown>) => ({ rowIds: [1], payments: [], total: 'INR 100', decisionsHash: 'a'.repeat(64), ...extra });
  const decide = (runId: string, cookie: string, toolCallId: string, decision = 'allow') =>
    api(`/runs/${runId}/approvals`, cookie, { method: 'POST', body: JSON.stringify({ toolCallId, decision }) });

  it('clerks cannot release payments or change bank details, but can answer supplier queries', async () => {
    const rel = parkApproval('run-clerk-1', { runId: 'run-clerk-1', threadId: 't', toolCallId: 'c1', name: 'release_payments', args: card({ dualApproval: false }) });
    const bank = parkApproval('run-clerk-1', { runId: 'run-clerk-1', threadId: 't', toolCallId: 'c2', name: 'update_vendor_bank', args: {} });
    const mailq = parkApproval('run-clerk-1', { runId: 'run-clerk-1', threadId: 't', toolCallId: 'c3', name: 'send_supplier_query', args: {} });
    expect((await decide('run-clerk-1', clerk, 'c1')).status).toBe(403);
    expect((await decide('run-clerk-1', clerk, 'c2')).status).toBe(403);
    expect((await decide('run-clerk-1', clerk, 'c3')).status).toBe(200);
    expect(await mailq).toEqual({ status: 'allow' });
    expect((await decide('run-clerk-1', approver1, 'c2')).status).toBe(200);
    expect(await bank).toEqual({ status: 'allow' });
    expect((await decide('run-clerk-1', owner, 'c1')).status).toBe(200);
    expect(await rel).toEqual({ status: 'allow' });
  });

  it('dual approval needs two different signed-in approvers and records both names and the hash', async () => {
    const hash = 'b'.repeat(64);
    let settled = false;
    const p = parkApproval('run-dual-1', { runId: 'run-dual-1', threadId: 't', toolCallId: 'd1', name: 'release_payments', args: card({ dualApproval: true, decisionsHash: hash }) }).then((d) => { settled = true; return d; });

    const first = await decide('run-dual-1', approver1, 'd1');
    expect(await first.json()).toMatchObject({ ok: true, awaitingSecond: true, firstSigner: { email: 'ann@acme-real.com' } });
    expect(settled).toBe(false);

    const again = await decide('run-dual-1', approver1, 'd1');
    expect(again.status).toBe(400);
    expect((await decide('run-dual-1', clerk, 'd1')).status).toBe(403);
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);

    const result = await (await api('/runs/run-dual-1/result', approver2)).json().catch(() => null) as any;
    if (result) expect(result.waitingForApproval?.[0]?.firstSigner?.email).toBe('ann@acme-real.com');

    const second = await decide('run-dual-1', approver2, 'd1');
    expect(second.status).toBe(200);
    expect(await p).toEqual({ status: 'allow' });

    const audit = await (await api('/audit?runId=run-dual-1', owner)).json() as any[];
    const done = audit.find((e) => e.action === 'release_payments_approved');
    expect(done.detail).toContain('ann');
    expect(done.detail).toContain('bob');
    expect(done.hash).toBe(hash);
    expect(audit.some((e) => e.action === 'release_payments_first_signature')).toBe(true);
  });
});
