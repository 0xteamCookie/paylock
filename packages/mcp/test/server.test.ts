import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createPaylockServer, type ServerContext } from '../src/server.js';

const CASE = path.resolve(__dirname, '../../../cases/case-01');

async function connect(extra: Partial<ServerContext> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-srv-'));
  const server = createPaylockServer({ root, ...extra });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) as any };
  };
  return { call, root };
}

describe('load_case runId', () => {
  it('uses the given runId and reuses the run when the same id and folder are loaded again', async () => {
    const { call } = await connect();
    const a = await call('load_case', { caseDir: CASE, runId: 'run-abc123' });
    expect(a.data.runId).toBe('run-abc123');
    expect(a.data.reused).toBeUndefined();
    await call('hold_payment', { runId: 'run-abc123', rowId: 1, reason: 'test hold' });
    const b = await call('load_case', { caseDir: CASE, runId: 'run-abc123' });
    expect(b.data.runId).toBe('run-abc123');
    expect(b.data.reused).toBe(true);
    expect(b.data.counts).toEqual(a.data.counts);
  });
  it('refuses a bad runId and a runId already used for another case folder', async () => {
    const { call } = await connect();
    expect((await call('load_case', { caseDir: CASE, runId: '../x' })).isError).toBe(true);
    expect((await call('load_case', { caseDir: CASE, runId: 'ab' })).isError).toBe(true);
    await call('load_case', { caseDir: CASE, runId: 'run-abc123' });
    const other = await call('load_case', { caseDir: path.resolve(CASE, '../case-02'), runId: 'run-abc123' });
    expect(other.isError).toBe(true);
    expect(other.data.error).toMatch(/another case folder/);
  });
  it('still makes a new run without runId', async () => {
    const { call } = await connect();
    const a = await call('load_case', { caseDir: CASE });
    const b = await call('load_case', { caseDir: CASE });
    expect(a.data.runId).not.toBe(b.data.runId);
  });
});

describe('propose_decisions hands out the approval card', () => {
  it('returns release_payments arguments that release_payments accepts, and refuses an edited copy', async () => {
    const { call } = await connect();
    const { data } = await call('load_case', { caseDir: CASE, runId: 'run-card01' });
    const p = await call('propose_decisions', { runId: data.runId, proposals: [], findings: [] });
    expect(p.isError).toBe(false);
    const calls = p.data.releaseCalls as { tool: string; args: any }[];
    expect(calls.length).toBeGreaterThan(0);
    const first = calls[0]!.args;
    expect(first.decisionsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.payments[0].account).toMatch(/^XXXX\d{0,4}$/);
    const edited = structuredClone(first);
    edited.payments[0].amount = '1.00';
    const bad = await call('release_payments', edited);
    expect(bad.isError).toBe(true);
    expect(bad.data.error).toMatch(/does not match/);
    expect(bad.data.hint).toMatch(/propose_decisions/);
    const good = await call('release_payments', first);
    expect(good.isError).toBe(false);
    expect(good.data.released.length + good.data.failed.length).toBe(first.payments.length);
    const again = await call('release_payments', first);
    expect(again.data.idempotentReplay).toBe(true);
  });
});

describe('verify_bank_account', () => {
  it('says "not configured" when no verifier is set up', async () => {
    const { call } = await connect({ verifier: null });
    const { data } = await call('load_case', { caseDir: CASE });
    const r = await call('verify_bank_account', { runId: data.runId, vendorId: 'V001' });
    expect(r.isError).toBe(false);
    expect(r.data).toMatchObject({ informational: true, configured: false, result: 'not configured' });
  });
  it('returns the score and the registered name, marked informational', async () => {
    const verifier = { verifyAccount: async () => ({ ok: true, nameMatchScore: 90, nameAtBank: 'ACME LTD', nameMatchResult: 'GOOD_PARTIAL_MATCH', provider: 'cashfree' }) };
    const { call } = await connect({ verifier });
    const { data } = await call('load_case', { caseDir: CASE });
    const list = await call('get_vendor', { runId: data.runId, vendorId: 'V001' });
    const r = await call('verify_bank_account', { runId: data.runId, vendorId: 'V001' });
    expect(list.isError).toBe(false);
    expect(r.data).toMatchObject({ informational: true, configured: true, nameMatchScore: 90, nameAtBank: 'ACME LTD', accountValid: true });
  });
  it('refuses an unknown vendor', async () => {
    const { call } = await connect({ verifier: null });
    const { data } = await call('load_case', { caseDir: CASE });
    expect((await call('verify_bank_account', { runId: data.runId, vendorId: 'NOPE' })).isError).toBe(true);
  });
});

describe('runs root', () => {
  it('puts a run in the workspace runs dir when the API created its folder there, else in the CLI root', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-ws-'));
    const cli = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-cli-'));
    const saved = { ws: process.env.PAYLOCK_WORKSPACE_RUNS_DIR, cli: process.env.PAYLOCK_RUNS_DIR };
    process.env.PAYLOCK_WORKSPACE_RUNS_DIR = ws;
    process.env.PAYLOCK_RUNS_DIR = cli;
    try {
      fs.mkdirSync(path.join(ws, 'run-ws0001'));
      const server = createPaylockServer({});
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't', version: '0' });
      await Promise.all([server.connect(a), client.connect(b)]);
      for (const runId of ['run-ws0001', 'run-cli001']) await client.callTool({ name: 'load_case', arguments: { caseDir: CASE, runId } });
      expect(fs.existsSync(path.join(ws, 'run-ws0001', 'state.sqlite'))).toBe(true);
      expect(fs.existsSync(path.join(cli, 'run-cli001', 'state.sqlite'))).toBe(true);
      expect(fs.existsSync(path.join(ws, 'run-cli001'))).toBe(false);
    } finally {
      for (const [k, v] of [['PAYLOCK_WORKSPACE_RUNS_DIR', saved.ws], ['PAYLOCK_RUNS_DIR', saved.cli]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});
