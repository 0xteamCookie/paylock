import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApi } from '../src/api.js';
import { REPO_ROOT } from '../src/env.js';
import { Store } from '../../mcp/src/store.js';
import { fixtureCase } from '../../mcp/test/helpers.js';

let server: Server;
let base: string;
let tmp: string;
let runsDir: string;
const RUN = '20261214120000-abc123';

beforeAll(async () => {
  process.env.TF_HOST = 'http://127.0.0.1:1';
  process.env.TF_API_KEY = 'x';
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-api-'));
  runsDir = path.join(tmp, '.runs');
  const runDir = path.join(runsDir, RUN);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'bank_upload.csv'), 'run_id,row_id\nx,1\n');
  fs.writeFileSync(path.join(runDir, 'audit.json'), '{"runId":"x"}');
  fs.writeFileSync(path.join(runDir, 'state.sqlite.secret'), 'nope');
  fs.writeFileSync(path.join(runDir, 'decisions.json'), JSON.stringify({ runId: RUN, result: { decisions: [] }, overrides: [], rejectedFindings: [] }));
  const store = new Store(RUN, runsDir);
  store.setCase(fixtureCase(tmp));
  store.addPayout({ runId: RUN, rowId: 1, vendorId: 'V1', amount: 100000, currency: 'INR', payoutId: 'P1', status: 'SUCCESS', provider: 'mock', at: '2026-12-14T00:00:00Z' });
  store.db.close();
  fs.mkdirSync(path.join(tmp, 'outside'));
  server = startApi(0, { auth: 'off', repoRoot: REPO_ROOT, runsDir });
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('GET /health', () => {
  it('reports MCP and TrueForge reachability without secrets', async () => {
    const r = await fetch(`${base}/health`);
    const body = (await r.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['api', 'mcp', 'ok', 'trueforge']);
    expect(body.api).toBe(true);
    expect(r.status).toBe(body.ok ? 200 : 503);
  });
});

const get = (p: string) => fetch(base + p);

describe('models', () => {
  it('GET /models lists the aliases when the gateway is unreachable, plus the default', async () => {
    const body = await (await get('/models')).json() as { default: string; models: { name: string; id: string }[] };
    expect(body.default).toBeTruthy();
    expect(body.models.map((m) => m.name)).toEqual(expect.arrayContaining(['sonnet', 'haiku', 'gpt']));
    expect(body.models.find((m) => m.name === 'haiku')?.id).toBe('tfy-managed/claude-haiku-5-5');
  });

  it.each([5, '', 'a b', '../x'])('POST /runs refuses model %j', async (model) => {
    const res = await fetch(`${base}/runs`, { method: 'POST', body: JSON.stringify({ caseDir: 'samples/clean-week', model }) });
    expect(res.status).toBe(400);
  });
});

describe('GET /cases/inspect', () => {
  it('returns counts, notes, problems, documents and previews for a sample', async () => {
    const res = await get('/cases/inspect?dir=samples/clean-week');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, any>;
    expect(body.counts.payments).toBeGreaterThan(0);
    expect(body.payments).toHaveLength(Math.min(50, body.counts.payments));
    expect(body.vendors[0]).toHaveProperty('vendorId');
    expect(body.vendors[0]).not.toHaveProperty('account');
    expect(Array.isArray(body.mappingNotes)).toBe(true);
    expect(Array.isArray(body.inputProblems)).toBe(true);
    expect(Array.isArray(body.documents)).toBe(true);
    expect(JSON.stringify(body)).not.toContain('expected');
  });

  it.each(['..', '../package.json', '../../etc', '/etc', 'packages', 'samples', '', 'samples/../packages', 'samples/clean-week/expected.json', 'samples/nope'])(
    'refuses %j',
    async (dir) => {
      expect((await get(`/cases/inspect?dir=${encodeURIComponent(dir)}`)).status).toBe(400);
    },
  );

  it('refuses a symlink that leaves the allowed roots', async () => {
    const link = path.join(REPO_ROOT, 'uploads', 'escape-test');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    try {
      fs.symlinkSync(path.join(tmp, 'outside'), link);
      expect((await get('/cases/inspect?dir=uploads/escape-test')).status).toBe(400);
    } finally {
      fs.rmSync(link, { force: true });
      try { fs.rmdirSync(path.join(REPO_ROOT, 'uploads')); } catch { /* not empty or not ours */ }
    }
  });
});

describe('GET /runs/:id/result', () => {
  it('includes payments, vendors, payouts and the decisions', async () => {
    const body = await (await get(`/runs/${RUN}/result`)).json() as Record<string, any>;
    expect(body.result).toEqual({ decisions: [] });
    expect(body.payments).toHaveLength(6);
    expect(body.vendors[0]).toEqual({ vendorId: 'V1', name: 'Vendor V1 Pvt Ltd' });
    expect(body.payouts[0]).toMatchObject({ rowId: 1, status: 'processed', reference: 'P1', account: '123456789012' });
    expect(body.outbox).toEqual([]);
  });

  it('404s for an unknown run', async () => {
    expect((await get('/runs/20261214120000-ffffff/result')).status).toBe(404);
  });
});

describe('GET /runs/:id/files/:name', () => {
  it('serves bank_upload.csv as an attachment', async () => {
    const res = await get(`/runs/${RUN}/files/bank_upload.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="bank_upload.csv"');
    expect(await res.text()).toContain('row_id');
  });

  it('serves audit.json as an attachment', async () => {
    const res = await get(`/runs/${RUN}/files/audit.json`);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="audit.json"');
  });

  it.each(['decisions.json', 'state.sqlite', 'state.sqlite.secret', '..%2Fbank_upload.csv', '__proto__', 'constructor'])('refuses %s', async (name) => {
    expect((await get(`/runs/${RUN}/files/${name}`)).status).toBe(404);
  });

  it('404s when the file does not exist yet', async () => {
    fs.mkdirSync(path.join(runsDir, '20261214120001-def456'), { recursive: true });
    expect((await get('/runs/20261214120001-def456/files/bank_upload.csv')).status).toBe(404);
  });
});

describe('GET /runs/:id/board', () => {
  const PROV = '20261214130000-def456';
  it('shows the provisional board until decisions.json exists, then the final one', async () => {
    const dir = path.join(runsDir, PROV);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'provisional.json'), JSON.stringify({ runId: PROV, stage: 'provisional', result: { decisions: [{ rowId: 1 }] } }));
    const a = await (await get(`/runs/${PROV}/board`)).json() as Record<string, any>;
    expect(a.stage).toBe('provisional');
    expect(a.result.decisions).toHaveLength(1);
    fs.writeFileSync(path.join(dir, 'decisions.json'), JSON.stringify({ runId: PROV, finalisedBy: 'watchdog', result: { decisions: [{ rowId: 1 }, { rowId: 2 }] } }));
    const b = await (await get(`/runs/${PROV}/board`)).json() as Record<string, any>;
    expect(b.stage).toBe('final');
    expect(b.finalisedBy).toBe('watchdog');
    expect(b.result.decisions).toHaveLength(2);
  });
  it('is 404 for an unknown run', async () => {
    expect((await get('/runs/20261214130000-nope99/board')).status).toBe(404);
  });
});
