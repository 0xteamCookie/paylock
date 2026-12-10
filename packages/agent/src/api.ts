// Tiny local API for the web app, on 127.0.0.1:8788.
//   POST /runs {caseDir}                 start a run, returns {runId}
//   GET  /runs/:id/events                SSE relay of the run's events (replays from the start)
//   POST /runs/:id/approvals {toolCallId, decision: 'allow'|'deny', reason?}
//   GET  /runs/:id/result                decisions.json written by the MCP server, plus run status and cost
//   GET  /cases                          sample and case folders
// Approval answers wait for the person: the run stays paused until one arrives.

import { existsSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import * as path from 'node:path';
import { loadEnv, REPO_ROOT } from './env.js';
import { newRunId, readDecisions, runCase, type ApprovalRequest, type RunOutcome } from './runCase.js';
import { setupAll } from './setup.js';
import { startTrueForge } from './startTrueForge.js';
import { TrueForgeClient, type ApprovalDecision } from './trueforgeClient.js';
import type { RunEvent } from './turnRunner.js';

export const API_PORT = 8788;

interface Run {
  id: string;
  caseDir: string;
  startedAt: number;
  events: RunEvent[];
  listeners: Set<ServerResponse>;
  pending: Map<string, { resolve: (d: ApprovalDecision) => void; req: ApprovalRequest }>;
  outcome?: RunOutcome;
  error?: string;
}

const runs = new Map<string, Run>();
let ready: Promise<void> | undefined;

function send(res: ServerResponse, ev: RunEvent): void {
  res.write(`data: ${JSON.stringify(ev)}\n\n`);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString();
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Resolve a case folder the caller named, and only allow folders under the repo. */
function resolveCase(input: string): string | undefined {
  const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(REPO_ROOT, input);
  const rel = path.relative(REPO_ROOT, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return existsSync(abs) ? abs : undefined;
}

function listCases(): { name: string; group: string; path: string }[] {
  const out: { name: string; group: string; path: string }[] = [];
  for (const group of ['samples', 'cases']) {
    const root = path.join(REPO_ROOT, group);
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (d.isDirectory()) out.push({ name: d.name, group, path: `${group}/${d.name}` });
    }
  }
  return out;
}

function ensureReady(): Promise<void> {
  ready ??= (async () => {
    if ((await startTrueForge()) === 'failed') throw new Error('TrueForge did not start.');
    await setupAll(new TrueForgeClient());
  })().catch((e) => {
    ready = undefined; // let the next run try again
    throw e;
  });
  return ready;
}

function startRun(caseDir: string): Run {
  const run: Run = { id: newRunId(), caseDir, startedAt: Date.now(), events: [], listeners: new Set(), pending: new Map() };
  runs.set(run.id, run);
  const push = (ev: RunEvent) => {
    run.events.push(ev);
    for (const l of run.listeners) send(l, ev);
  };
  void (async () => {
    try {
      await ensureReady();
      run.outcome = await runCase(caseDir, {
        tf: new TrueForgeClient(),
        runId: run.id,
        onEvent: push,
        onApproval: (req) =>
          new Promise<ApprovalDecision>((resolve) => run.pending.set(req.toolCallId, { resolve, req })),
      });
    } catch (e) {
      run.error = e instanceof Error ? e.message : String(e);
      push({ kind: 'done', runId: run.id, status: 'error', message: run.error });
    } finally {
      for (const l of run.listeners) l.end();
      run.listeners.clear();
    }
  })();
  return run;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return void res.writeHead(204).end();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/cases') return json(res, 200, listCases());

  if (req.method === 'POST' && url.pathname === '/runs') {
    const body = await readBody(req);
    const dir = typeof body.caseDir === 'string' ? resolveCase(body.caseDir) : undefined;
    if (!dir) return json(res, 400, { error: 'caseDir must be an existing folder inside the Paylock repo.' });
    const run = startRun(dir);
    return json(res, 202, { runId: run.id });
  }

  if (parts[0] === 'runs' && parts[1]) {
    const run = runs.get(parts[1]);
    if (!run) return json(res, 404, { error: 'Unknown run.' });

    if (req.method === 'GET' && parts[2] === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      for (const ev of run.events) send(res, ev);
      const finished = run.events.some((e) => e.kind === 'done');
      if (finished) return void res.end();
      run.listeners.add(res);
      res.on('close', () => run.listeners.delete(res));
      return;
    }

    if (req.method === 'POST' && parts[2] === 'approvals') {
      const body = await readBody(req);
      const id = String(body.toolCallId ?? '');
      const slot = run.pending.get(id);
      if (!slot) return json(res, 404, { error: 'No approval is waiting for that tool call.' });
      run.pending.delete(id);
      const decision: ApprovalDecision =
        body.decision === 'allow'
          ? { status: 'allow' }
          : { status: 'deny', reason: String(body.reason ?? '').trim() || 'Denied by the reviewer.' };
      slot.resolve(decision);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && parts[2] === 'result') {
      const o = run.outcome;
      return json(res, 200, {
        runId: run.id,
        finished: !!(o || run.error),
        status: o?.status ?? (run.error ? 'error' : 'running'),
        message: o?.message ?? run.error,
        sessionId: o?.sessionId,
        sessionUrl: o?.sessionUrl,
        costUsd: o?.costUsd,
        summary: o?.summary,
        waitingForApproval: [...run.pending.values()].map((p) => p.req),
        decisions: readDecisions(REPO_ROOT, run.id, run.startedAt) ?? null,
      });
    }
  }
  json(res, 404, { error: 'Not found.' });
}

export function startApi(port = API_PORT) {
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });
  server.listen(port, '127.0.0.1', () => console.log(`Paylock agent API on http://127.0.0.1:${port}`));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  loadEnv();
  startApi();
}
