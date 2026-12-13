// npm run workspace:loadtest [-- --runs 2000 --audit 50000 --vendors 1000 --n 200]: builds a synthetic workspace in a temp
// dir, serves it through the real API and prints p50/p95/max latency per list endpoint at limit 50. Target: p95 under 50 ms.
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startApi } from '../packages/agent/src/api.js';
import { generateWorkspace } from './lib/workspace-fixture.js';

const arg = (k: string, d: number) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const size = { runs: arg('runs', 2000), audit: arg('audit', 50000), vendors: arg('vendors', 1000) };
const N = arg('n', 200);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-load-'));
let t = Date.now();
const fx = generateWorkspace(root, size);
console.log(`Generated ${size.runs} runs, ~${size.audit} audit entries, ${size.vendors} vendors in ${Date.now() - t} ms.`);

const server = startApi(0, { auth: 'off', repoRoot: root, runsDir: fx.runsDir, dataDir: fx.dataDir, workspace: { loadCase: fx.loadCase, fetch: (async () => new Response('{}', { status: 503 })) as typeof fetch } });
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const get = async (p: string) => {
  const s = performance.now();
  const r = await fetch(base + p);
  const body = await r.text();
  if (!r.ok) throw new Error(`${p}: ${r.status} ${body.slice(0, 120)}`);
  return { ms: performance.now() - s, body: JSON.parse(body) as { items: unknown[]; nextCursor: string | null; total: number } };
};

t = Date.now();
await get('/runs?limit=1');
await get('/vendors?limit=1');
console.log(`First request (builds workspace.db from the files): ${Date.now() - t} ms.\n`);

const mid = fx.runIds[Math.floor(fx.runIds.length / 2)]!;
const cases: [string, string][] = [
  ['GET /runs', '/runs?limit=50'],
  ['GET /runs status+q', '/runs?limit=50&status=approved&q=run%2012'],
  ['GET /runs/:id/payouts', `/runs/${mid}/payouts?limit=50`],
  ['GET /payouts', '/payouts?limit=50'],
  ['GET /payouts rail+status', '/payouts?limit=50&rail=wise&status=paid'],
  ['GET /audit', '/audit?limit=50'],
  ['GET /audit runId', `/audit?limit=50&runId=${mid}`],
  ['GET /audit actor+dates', '/audit?limit=50&actor=agent&from=2026-03-01&to=2026-06-01'],
  ['GET /audit q', '/audit?limit=50&q=step_7'],
  ['GET /vendors', '/vendors?limit=50'],
  ['GET /vendors flagged+q', '/vendors?limit=50&flagged=true&q=gmbh'],
  ['GET /inbox', '/inbox?limit=50'],
  ['GET /inbox flagged', '/inbox?limit=50&flagged=true'],
  ['GET /notifications', '/notifications?limit=50'],
];
const pct = (a: number[], p: number) => a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]!;
let worst = 0;
console.log(`${'endpoint'.padEnd(26)} ${'total'.padStart(7)} ${'p50'.padStart(8)} ${'p95'.padStart(8)} ${'max'.padStart(8)}  (ms, ${N} requests)`);
for (const [name, p] of cases) {
  await get(p);
  const ms: number[] = [];
  let total = 0;
  for (let i = 0; i < N; i++) {
    const r = await get(p);
    ms.push(r.ms);
    total = r.body.total;
    if (i % 25 === 24) await new Promise((r2) => setTimeout(r2, 40));
  }
  ms.sort((a, b) => a - b);
  worst = Math.max(worst, pct(ms, 95));
  console.log(`${name.padEnd(26)} ${String(total).padStart(7)} ${pct(ms, 50).toFixed(1).padStart(8)} ${pct(ms, 95).toFixed(1).padStart(8)} ${ms[ms.length - 1]!.toFixed(1).padStart(8)}`);
}

let cursor: string | null = null;
let seen = 0;
const deep = performance.now();
do {
  const r: Awaited<ReturnType<typeof get>> = await get(`/audit?limit=200${cursor ? `&cursor=${cursor}` : ''}`);
  seen += r.body.items.length;
  cursor = r.body.nextCursor;
} while (cursor);
console.log(`\nWalked all ${seen} audit entries by cursor in ${(performance.now() - deep).toFixed(0)} ms.`);
console.log(`Worst p95: ${worst.toFixed(1)} ms (target 50).`);
server.close();
fs.rmSync(root, { recursive: true, force: true });
process.exit(worst < 50 ? 0 : 1);
