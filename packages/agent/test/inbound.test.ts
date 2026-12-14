import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCase } from '../../core/src/index.js';
import { createInbound } from '../src/inbound.js';
import { REPO_ROOT } from '../src/env.js';
import { makeCtx } from '../src/workspace/ctx.js';
import { pollInbox } from '../src/workspace/inbox.js';

const env = { PAYLOCK_INBOUND_DOMAIN: 'in.paylock.test', PAYLOCK_INBOUND_WORKSPACES: 'acme,beta' };
let dir: string;
let inbound: string;
let server: ReturnType<typeof createInbound>;
let port: number;

const send = (to: string, text = 'hello', extra: Record<string, unknown> = {}, p = port) =>
  nodemailer.createTransport({ host: '127.0.0.1', port: p, secure: false, ignoreTLS: true, connectionTimeout: 3000 })
    .sendMail({ from: 'accounts@vendor.example', to, subject: 'Hi there', text, ...extra });

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-inbound-'));
  inbound = path.join(dir, 'inbound');
  server = createInbound({ env, dir: inbound, maxBytes: 50_000, log: () => {} });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const emls = () => fs.readdirSync(inbound).filter((n) => n.endsWith('.eml'));

describe('inbound receiver', () => {
  it('stores mail for a workspace address with its envelope', async () => {
    await send('ap-acme@in.paylock.test', 'bank details changed');
    expect(emls()).toHaveLength(1);
    const id = emls()[0]!.slice(0, -4);
    expect(fs.readFileSync(path.join(inbound, `${id}.eml`), 'utf8')).toContain('bank details changed');
    expect(JSON.parse(fs.readFileSync(path.join(inbound, `${id}.json`), 'utf8'))).toMatchObject({ mailFrom: 'accounts@vendor.example', rcptTo: ['ap-acme@in.paylock.test'] });
  });

  it('rejects other domains (no relay) and unknown workspaces', async () => {
    const before = emls().length;
    await expect(send('someone@gmail.example')).rejects.toMatchObject({ responseCode: 550 });
    await expect(send('ap-nobody@in.paylock.test')).rejects.toMatchObject({ responseCode: 550 });
    await expect(send('ap@in.paylock.test')).rejects.toMatchObject({ responseCode: 550 });
    expect(emls()).toHaveLength(before);
  });

  it('rejects a message over the size limit', async () => {
    const before = emls().length;
    await expect(send('ap-acme@in.paylock.test', 'x'.repeat(80_000))).rejects.toMatchObject({ responseCode: 552 });
    expect(emls()).toHaveLength(before);
  });

  it('limits connections per address', async () => {
    const s = createInbound({ env, dir: inbound, maxPerIp: 1, log: () => {} });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const p = (s.server.address() as AddressInfo).port;
    const net = await import('node:net');
    const a = net.connect(p, '127.0.0.1');
    await new Promise((r) => a.once('data', r));
    const b = net.connect(p, '127.0.0.1');
    const first = await new Promise<string>((r) => b.once('data', (d) => r(String(d))));
    expect(first.startsWith('421')).toBe(true);
    a.destroy();
    b.destroy();
    s.close();
  });
});

describe('inbox folder source', () => {
  it('reads saved mail, flags a bank-change request, skips Paylock mail and mail for others', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-folder-'));
    const folder = path.join(data, 'inbound');
    const s = createInbound({ env, dir: folder, log: () => {} });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const p = (s.server.address() as AddressInfo).port;
    await send('ap-acme@in.paylock.test', 'Please note our bank details have changed: use the new bank account below.', { from: 'accounts@harlowfinch.example' }, p);
    await send('ap-beta@in.paylock.test', 'for another workspace', {}, p);
    await send('ap-acme@in.paylock.test', 'ours', { headers: { 'X-Paylock-Vendor': 'V1' } }, p);
    const ctx = makeCtx(
      { repoRoot: REPO_ROOT, runsDir: path.join(data, '.runs'), dataDir: data, env: { ...env, PAYLOCK_INBOX_SOURCE: 'folder', PAYLOCK_INBOUND_DIR: folder, PAYLOCK_INBOX_ADDRESS: 'ap-acme@in.paylock.test' }, fetch: (async () => { throw new Error('no network'); }) as typeof fetch, sendMail: async () => {} },
      (d) => loadCase(d),
    );
    const r = await pollInbox(ctx);
    expect(r).toMatchObject({ fetched: 3, processed: 1 });
    const items = JSON.parse(fs.readFileSync(path.join(data, 'inbox.json'), 'utf8')) as { subject: string; signals: string[] }[];
    expect(items).toHaveLength(1);
    expect(items[0]!.signals).toContain('BANK_CHANGE_LANGUAGE');
    expect(await pollInbox(ctx)).toMatchObject({ fetched: 0 });
    expect(fs.readdirSync(folder).filter((n) => n.endsWith('.skip'))).toHaveLength(2);
    s.close();
    fs.rmSync(data, { recursive: true, force: true });
  });
});
