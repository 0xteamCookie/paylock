import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { finaliseRun, readProvisional } from '../src/board.js';
import { loadCase, runChecks } from '../../core/src/index.js';
import { createPaylockServer } from '../src/server.js';
import { Store } from '../src/store.js';

const CASE = path.resolve(__dirname, '../../../cases/case-01');

async function connect() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-board-'));
  const server = createPaylockServer({ root });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!r.isError, data: JSON.parse(r.content[0]!.text) as any };
  };
  return { call, root };
}

describe('provisional board', () => {
  it('is written by load_case with code checks only, before any extraction', async () => {
    const { call, root } = await connect();
    const a = await call('load_case', { caseDir: CASE, runId: 'run-board01' });
    const runDir = path.join(root, 'run-board01');
    const prov = readProvisional(runDir)!;
    expect(prov.stage).toBe('provisional');
    expect(prov.provisional).toBe(true);
    expect(prov.result.decisions).toHaveLength(a.data.counts.payments);
    expect(fs.existsSync(path.join(runDir, 'decisions.json'))).toBe(false);
    // unread invoices show up as C24 holds in the preview
    expect(prov.result.decisions.some((d) => d.hits.some((h) => h.check === 'C24' && h.severity === 'hold'))).toBe(true);
  });
  it('is not rewritten when the run is loaded again', async () => {
    const { call, root } = await connect();
    await call('load_case', { caseDir: CASE, runId: 'run-board02' });
    const file = path.join(root, 'run-board02', 'provisional.json');
    const first = fs.readFileSync(file, 'utf8');
    await call('load_case', { caseDir: CASE, runId: 'run-board02' });
    expect(fs.readFileSync(file, 'utf8')).toBe(first);
  });
});

describe('finaliseRun (watchdog)', () => {
  it('writes decisions.json from code checks, marks it watchdog, holds unread documents with C24 and releases nothing', async () => {
    const { call, root } = await connect();
    await call('load_case', { caseDir: CASE, runId: 'run-board03' });
    const out = await finaliseRun('run-board03', root);
    expect(out?.finalisedBy).toBe('watchdog');
    expect(out?.stage).toBe('final');
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'run-board03', 'decisions.json'), 'utf8'));
    expect(onDisk.finalisedBy).toBe('watchdog');
    const c24 = onDisk.result.decisions.filter((d: any) => d.hits.some((h: any) => h.check === 'C24' && /has not been read/.test(h.message)));
    expect(c24.length).toBeGreaterThan(0);
    for (const d of c24) expect(d.decision).toBe('HOLD');
    const s = new Store('run-board03', root);
    expect(s.allPayouts()).toHaveLength(0);
    s.close();
  });
  it('refuses a late propose_decisions after the watchdog finalised the run', async () => {
    const { call, root } = await connect();
    await call('load_case', { caseDir: CASE, runId: 'run-board05' });
    await finaliseRun('run-board05', root);
    const r = await call('propose_decisions', { runId: 'run-board05', proposals: [], findings: [] });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.data)).toMatch(/finalised by the watchdog/);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'run-board05', 'decisions.json'), 'utf8')).finalisedBy).toBe('watchdog');
  });
  it('leaves an existing decisions.json alone', async () => {
    const { call, root } = await connect();
    await call('load_case', { caseDir: CASE, runId: 'run-board04' });
    const file = path.join(root, 'run-board04', 'decisions.json');
    fs.writeFileSync(file, JSON.stringify({ runId: 'run-board04', finalisedBy: 'agent', result: { decisions: [] } }));
    const out = await finaliseRun('run-board04', root);
    expect(out?.finalisedBy).toBe('agent');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).finalisedBy).toBe('agent');
  });
  it('returns undefined for an unknown run', async () => {
    expect(await finaliseRun('run-nothing1', fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-board-')))).toBeUndefined();
  });
});

describe('code email holds in runChecks (the watchdog fallback)', () => {
  const held = (input: Awaited<ReturnType<typeof loadCase>>) =>
    runChecks(input, { findings: [], extractions: [] }).decisions
      .filter((d) => d.hits.some((h) => h.origin === 'code' && (h.code === 'SOCIAL_ENGINEERING' || h.code === 'UNVERIFIED_BANK_CHANGE')))
      .map((d) => d.rowId).sort((a, b) => a - b);
  it('holds only the vendors whose emails carry strong code signals', async () => {
    expect(held(await loadCase(path.resolve(__dirname, '../../../samples/fraud-week')))).toEqual([3, 4, 9, 10]);
    expect(held(await loadCase(path.resolve(__dirname, '../../../samples/clean-week')))).toEqual([]);
    expect(held(await loadCase(path.resolve(__dirname, '../../../samples/messy-week')))).toEqual([]);
  });
});
