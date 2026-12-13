// Tiny local API for the web app, on 127.0.0.1:PAYLOCK_API_PORT (default 8788).
//   POST /runs {caseDir, model?, name?, trigger?}  start a run, returns {runId, model, name}. model is a name from GET /models
//   GET  /workspace /runs /runs/:id/payouts /payouts /audit /vendors /inbox /notifications /settings, POST /notifications/:id/read,
//   PUT  /settings                       the workspace API, see ./workspace/types.ts
//   GET  /health                         {ok, api, mcp, trueforge}: 200 when MCP and TrueForge answer, else 503. No secrets
//   GET  /models                         {default, models:[{name, id}]}: registered gateway models and the server default
//   GET  /runs/:id/events                SSE relay of the run's events (replays from the start)
//   POST /runs/:id/approvals {toolCallId, decision: 'allow'|'deny', reason?}
//   GET  /runs/:id/result                run status and cost, plus decisions.json (result, overrides,
//                                        rejectedFindings), payouts, outbox, payments and vendors
//   GET  /runs/:id/board                 the board: provisional code-check decisions until decisions.json exists, then the final ones.
//                                        `stage` is "provisional" or "final"; `finalisedBy` is "agent" or "watchdog" once final
//   GET  /runs/:id/files/<name>          download bank_upload.csv or audit.json
//   GET  /cases                          sample and case folders
//   GET  /cases/inspect?dir=             counts, mapping notes, input problems, documents and a preview
// Approval answers wait for the person: the run stays paused until one arrives.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import * as path from 'node:path';
import { loadCase } from '../../core/src/index.js';
import type { CaseInput } from '../../core/src/types.js';
import { Store } from '../../mcp/src/store.js';
import { workspaceRunsDir } from '../../mcp/src/workspaceData.js';
import { handleXero, xeroAfterRun } from './connectors/xero/routes.js';
import { loadEnv, REPO_ROOT } from './env.js';
import { makeCtx, noticePayoutsFailed, noticeRunReady, noticeWatchdog, startInboxPoller, workspaceRoute, writeMeta, addEvent, devUser, defaultRunName, readStored, BadQuery, parsePageQuery, pageArray, emit, getIndex, recordApprovalRequested, recordFirstSignature, recordDecision, expirePending, type CurrentUser, type LiveRun, type WorkspaceCtx } from './workspace/index.js';
import { canApprove, createAuthService, type AuthOptions, type AuthService } from './auth/index.js';
import type { RunTrigger } from './workspace/types.js';
import { newRunId, runCase, type ApprovalRequest, type RunOutcome } from './runCase.js';
import { effectiveModel, listModels, setupAll, type ModelChoice } from './setup.js';
import { startTrueForge, TRUEFORGE_URL } from './startTrueForge.js';
import { assertMailConfigured } from '../../mcp/src/transport.js';
import { TrueForgeClient, type ApprovalDecision } from './trueforgeClient.js';
import type { RunEvent } from './turnRunner.js';

export const API_PORT = 8788;
const apiPort = () => Number(process.env.PAYLOCK_API_PORT || API_PORT);

interface Signer { id: string; name: string; email: string; at: string }

interface Run {
  id: string;
  caseDir: string;
  model: string;
  startedAt: number;
  events: RunEvent[];
  listeners: Set<ServerResponse>;
  pending: Map<string, { resolve: (d: ApprovalDecision) => void; req: ApprovalRequest; first?: Signer }>;
  outcome?: RunOutcome;
  error?: string;
  noticedApproval?: boolean;
}

export interface ApiOptions {
  /** Folder that holds samples/, cases/ and uploads/. Defaults to the repo root. */
  repoRoot?: string;
  /** Folder that holds one sub-folder per run. Defaults to PAYLOCK_WORKSPACE_RUNS_DIR or <data dir>/runs. */
  runsDir?: string;
  /** Folder for settings.json, vendor-flags.json, inbox and notifications. Defaults to PAYLOCK_DATA_DIR or <repo>/data. */
  dataDir?: string;
  /** Poll the forwarding inbox on an interval. Off unless asked: the CLI entry turns it on. */
  pollInbox?: boolean;
  /** Swap the outside world (fetch, SMTP, clock, env) for tests. */
  workspace?: Partial<Pick<WorkspaceCtx, 'fetch' | 'sendMail' | 'now' | 'env' | 'loadCase'>>;
  /** Sign-in. Always on unless a test passes 'off', which serves everything as the dev user (PAYLOCK_DEV_USER_*). */
  auth?: 'off' | Pick<AuthOptions, 'sendMail' | 'now' | 'otpPerMinute'>;
}

const TRIGGERS: RunTrigger[] = ['upload', 'schedule', 'connector', 'manual'];
const NAME_MAX = 80;
const INSPECT_ROOTS = ['samples', 'cases', 'uploads'];
const RUN_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const DOWNLOADS: Record<string, string> = {
  'bank_upload.csv': 'text/csv; charset=utf-8',
  'audit.json': 'application/json; charset=utf-8',
};
const PREVIEW_ROWS = 50;

const MODEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,99})$/;
const MODELS_TTL_MS = 5 * 60_000;
let modelsCache: { at: number; models: ModelChoice[] } | undefined;

async function cachedModels(): Promise<ModelChoice[]> {
  if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.models;
  const models = await listModels().catch(() => []);
  if (models.length) modelsCache = { at: Date.now(), models };
  return models;
}

export function resetModelsCache(): void {
  modelsCache = undefined;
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

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** A case folder under samples/, cases/ or uploads/ (symlinks resolved), or undefined. */
function resolveInspectDir(repoRoot: string, input: string): string | undefined {
  if (!input || input.includes('\0')) return undefined;
  try {
    const abs = path.resolve(repoRoot, input);
    const real = realpathSync(abs);
    if (!statSync(real).isDirectory()) return undefined;
    for (const g of INSPECT_ROOTS) {
      const root = path.join(repoRoot, g);
      if (existsSync(root) && isInside(realpathSync(root), real)) return real;
    }
  } catch {
    /* missing path */
  }
  return undefined;
}

async function inspectCase(dir: string) {
  const c = await loadCase(dir);
  return {
    dir,
    counts: { payments: c.payments.length, vendors: c.vendors.length, ledger: c.ledger.length, inbox: c.inbox.length, documents: c.documents.length },
    mappingNotes: c.mappingNotes,
    inputProblems: c.inputProblems,
    documents: c.documents,
    payments: c.payments.slice(0, PREVIEW_ROWS).map((p) => ({ rowId: p.rowId, vendorId: p.vendorId, invoiceRefs: p.invoiceRefs, amount: p.amount, currency: p.currency, mode: p.mode })),
    vendors: c.vendors.slice(0, PREVIEW_ROWS).map((v) => ({ vendorId: v.vendorId, name: v.name, status: v.status })),
  };
}

/** The run's folder: the one named after the run id, else the newest one with decisions written since the run began. */
function findRunDir(runsDir: string, runId: string, since?: number): string | undefined {
  if (!RUN_ID_RE.test(runId)) return undefined;
  const direct = path.join(runsDir, runId);
  if (existsSync(direct)) return direct;
  if (since === undefined || !existsSync(runsDir)) return undefined;
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(runsDir, d.name))
    .filter((d) => existsSync(path.join(d, 'decisions.json')) && statSync(path.join(d, 'decisions.json')).mtimeMs >= since)
    .sort((a, b) => statSync(path.join(b, 'decisions.json')).mtimeMs - statSync(path.join(a, 'decisions.json')).mtimeMs)[0];
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function payoutStatus(s: string): 'processed' | 'pending' | 'failed' | 'reversed' {
  return s === 'SUCCESS' ? 'processed' : s === 'FAILED' ? 'failed' : s === 'REVERSED' ? 'reversed' : 'pending';
}

function readOutbox(runDir: string) {
  const dir = path.join(runDir, 'outbox');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.eml')).sort().map((f) => {
    const raw = readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
    const [head = '', ...rest] = raw.split('\n\n');
    const h = (n: string) => new RegExp(`^${n}:\\s*(.*)$`, 'im').exec(head)?.[1]?.trim() ?? '';
    return { id: f, kind: 'supplier-query', to: h('To'), subject: h('Subject'), body: rest.join('\n\n').trim(), sentAt: h('Date') || undefined, vendorId: h('X-Paylock-Vendor') || undefined };
  });
}

/** Payments and vendors of the run's case, from the MCP run state, else from the case folder. */
async function caseOf(runDir: string | undefined, run: Run | undefined, runId: string, runsDir: string): Promise<CaseInput | undefined> {
  try {
    const id = runDir ? path.basename(runDir) : runId;
    if (Store.exists(id, runsDir)) {
      const store = new Store(id, runsDir);
      try {
        return store.getCase();
      } finally {
        store.db.close();
      }
    }
  } catch {
    /* no case saved yet */
  }
  try {
    return run ? await loadCase(run.caseDir) : undefined;
  } catch {
    return undefined;
  }
}

async function runResult(runsDir: string, runId: string, run: Run | undefined) {
  const runDir = findRunDir(runsDir, runId, run?.startedAt);
  const o = run?.outcome;
  const dec = runDir ? readJson(path.join(runDir, 'decisions.json')) : undefined;
  const prov = !dec && runDir ? readJson(path.join(runDir, 'provisional.json')) : undefined;
  const board = dec ?? prov;
  const c = board ? await caseOf(runDir, run, runId, runsDir) : undefined;
  const byRow = new Map((c?.payments ?? []).map((p) => [p.rowId, p]));
  let payouts: unknown[] = [];
  if (runDir && Store.exists(path.basename(runDir), runsDir)) {
    const store = new Store(path.basename(runDir), runsDir);
    try {
      payouts = store.allPayouts().map((p) => {
        const row = byRow.get(p.rowId);
        return {
          rowId: p.rowId, vendorId: p.vendorId, amount: p.amount, currency: p.currency, status: payoutStatus(p.status),
          reference: p.payoutId, account: row?.account, ifsc: row?.ifscOrIban, at: p.at, note: p.detail,
        };
      });
    } finally {
      store.db.close();
    }
  }
  return {
    runId,
    finished: !!(o || run?.error),
    status: o?.status ?? (run?.error ? 'error' : 'running'),
    message: o?.message ?? run?.error,
    model: run?.model,
    sessionId: o?.sessionId,
    sessionUrl: o?.sessionUrl,
    costUsd: o?.costUsd,
    summary: o?.summary,
    waitingForApproval: [...(run?.pending.values() ?? [])].map((p) => ({ ...p.req, ...(p.first ? { firstSigner: { name: p.first.name, email: p.first.email, at: p.first.at } } : {}) })),
    stage: dec ? 'final' : prov ? 'provisional' : undefined,
    finalisedBy: dec ? (dec.finalisedBy ?? 'agent') : undefined,
    result: board?.result,
    overrides: dec?.overrides ?? [],
    rejectedFindings: dec?.rejectedFindings ?? [],
    payouts,
    outbox: runDir ? readOutbox(runDir) : [],
    payments: c?.payments,
    vendors: c?.vendors.map((v) => ({ vendorId: v.vendorId, name: v.name })),
  };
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

/** Parks an approval on a run the way a live run does. For tests, which have no TrueForge. */
export function parkApproval(runId: string, req: ApprovalRequest): Promise<ApprovalDecision> {
  const run = runs.get(runId) ?? { id: runId, caseDir: '', model: 'test', startedAt: Date.now(), events: [], listeners: new Set(), pending: new Map() };
  runs.set(runId, run);
  return new Promise((resolve) => run.pending.set(req.toolCallId, { resolve, req }));
}

function liveRuns(): Map<string, LiveRun> {
  return new Map([...runs].map(([id, r]) => [id, { finished: !!(r.outcome || r.error), error: !!r.error || r.outcome?.status === 'error', pendingApprovals: r.pending.size }]));
}

function startRun(ctx: WorkspaceCtx, caseDir: string, o: { model?: string; name?: string; trigger?: RunTrigger } = {}): Run {
  const stored = readStored(ctx);
  const model = o.model ?? stored.defaultModel;
  const run: Run = { id: newRunId(), caseDir, model: effectiveModel(model), startedAt: Date.now(), events: [], listeners: new Set(), pending: new Map() };
  runs.set(run.id, run);
  const name = o.name ?? defaultRunName(new Date(run.startedAt));
  const trigger = o.trigger ?? (path.relative(ctx.repoRoot, caseDir).startsWith('uploads') ? 'upload' : 'manual');
  const runDir = path.join(ctx.runsDir, run.id);
  const safely = (f: () => unknown) => {
    try {
      const r = f();
      if (r instanceof Promise) r.catch(() => {});
    } catch { /* workspace bookkeeping never stops a run */ }
  };
  safely(() => {
    mkdirSync(runDir, { recursive: true });
    writeMeta(runDir, { name, trigger, source: path.relative(ctx.repoRoot, caseDir) || caseDir, model: run.model, startedAt: new Date(run.startedAt).toISOString() });
    addEvent(ctx, { actor: 'code', action: 'run_started', runId: run.id, detail: `${name} started from ${trigger}.` });
  });
  const push = (ev: RunEvent) => {
    run.events.push(ev);
    for (const l of run.listeners) send(l, ev);
    emit(ctx, { type: 'run.event', runId: run.id, event: ev });
  };
  emit(ctx, { type: 'runs.changed' });
  void (async () => {
    try {
      await ensureReady();
      run.outcome = await runCase(caseDir, {
        tf: new TrueForgeClient(),
        ...(model ? { model } : {}),
        ...(stored.watchdogSeconds !== undefined ? { watchdogMs: stored.watchdogSeconds * 1000 } : {}),
        runId: run.id,
        runsDir: ctx.runsDir,
        onEvent: push,
        onApproval: (req) => {
          safely(() => recordApprovalRequested(ctx, req));
          if (!run.noticedApproval) {
            run.noticedApproval = true;
            safely(() => noticeRunReady(ctx, run.id));
          }
          return new Promise<ApprovalDecision>((resolve) => run.pending.set(req.toolCallId, { resolve, req }));
        },
      });
      await xeroAfterRun(caseDir, run.id, ctx.runsDir);
    } catch (e) {
      run.error = e instanceof Error ? e.message : String(e);
      push({ kind: 'done', runId: run.id, status: 'error', message: run.error });
    } finally {
      for (const l of run.listeners) l.end();
      run.listeners.clear();
      safely(() => writeMeta(runDir, { finishedAt: new Date().toISOString(), ...(run.outcome?.costUsd !== undefined ? { costUsd: run.outcome.costUsd } : {}) }));
      if (run.outcome?.finalisedBy === 'watchdog') {
        safely(() => addEvent(ctx, { actor: 'watchdog', action: 'run_finalised', runId: run.id, detail: 'Decisions were written from code checks at the watchdog deadline.' }));
        safely(() => noticeWatchdog(ctx, run.id));
      }
      safely(() => noticePayoutsFailed(ctx, run.id));
      safely(() => expirePending(ctx, run.id));
      emit(ctx, { type: 'runs.changed' });
    }
  })();
  return run;
}

async function handle(req: IncomingMessage, res: ServerResponse, repoRoot: string, runsDir: string, ctx: WorkspaceCtx, svc: AuthService | undefined): Promise<void> {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return void res.writeHead(204).end();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/health') {
    const up = (u: string) => fetch(u, { signal: AbortSignal.timeout(2000) }).then((r) => r.status < 500, () => false);
    const [mcp, trueforge] = await Promise.all([up(`http://127.0.0.1:${process.env.PAYLOCK_MCP_PORT || 8787}/mcp`), up(TRUEFORGE_URL)]);
    return json(res, mcp && trueforge ? 200 : 503, { ok: mcp && trueforge, api: true, mcp, trueforge });
  }

  if (svc && (url.pathname === '/auth' || url.pathname.startsWith('/auth/'))) {
    await svc.ready;
    req.url = `/api${req.url}`;
    return svc.handler(req, res);
  }

  // Everything below needs a signed-in member. The Xero callback is Xero's redirect and carries its own state check.
  let user: CurrentUser;
  if (!svc) user = devUser(ctx.env);
  else if (url.pathname !== '/connect/xero/callback') {
    const who = await svc.whoIs(req);
    if (who === null) return json(res, 401, { error: 'Sign in to continue.' });
    if (who === 'no-invite') return json(res, 403, { error: 'Ask your workspace owner for an invite.' });
    user = who;
  } else user = devUser(ctx.env);

  // Xero connector routes (connectors/xero/routes.ts)
  if (await handleXero(req, res, url, { repoRoot, runsDir })) return;

  if (parts[0] === 'people' && svc) {
    await svc.ready;
    if (req.method === 'GET' && parts.length === 1) {
      try {
        const sp = url.searchParams;
        const q = (sp.get('q') ?? '').trim().toLowerCase();
        const role = sp.get('role');
        const rows = svc.people().filter((p) => (!role || p.role === role) && (!q || p.email.includes(q) || p.name.toLowerCase().includes(q)));
        const by = sp.get('sort')?.replace(/^-/, '') ?? 'email';
        if (!['email', 'name', 'lastSignIn'].includes(by)) throw new BadQuery('sort must be one of: email, name, lastSignIn.');
        const pq = parsePageQuery(sp, { cols: { email: 'email', name: 'name', lastSignIn: 'lastSignIn' }, default: 'email' });
        return json(res, 200, pageArray(rows, pq, (p) => String(p[by as 'email' | 'name' | 'lastSignIn'] ?? ''), (p) => p.email));
      } catch (e) {
        if (e instanceof BadQuery) return json(res, 400, { error: e.message });
        throw e;
      }
    }
    if (user.role !== 'owner') return json(res, 403, { error: 'Only the workspace owner can manage people.' });
    const reply = (r: ReturnType<AuthService['invite']>) => (r.ok ? json(res, 200, r.person ?? { ok: true }) : json(res, r.status, { error: r.error }));
    if (req.method === 'POST' && parts.length === 1) {
      const b = await readBody(req);
      const r = svc.invite(user, String(b.email ?? ''), b.role);
      if (r.ok) try { addEvent(ctx, { actor: 'owner', action: 'person_invited', detail: `${user.name} invited ${r.person!.email} as ${r.person!.role}.` }); } catch { /* the audit note never blocks */ }
      return reply(r);
    }
    if (req.method === 'PUT' && parts.length === 1) {
      const b = await readBody(req);
      const r = svc.setRole(user, String(b.email ?? ''), b.role);
      if (r.ok) try { addEvent(ctx, { actor: 'owner', action: 'person_role_changed', detail: `${user.name} made ${r.person!.email} ${r.person!.role}.` }); } catch { /* the audit note never blocks */ }
      return reply(r);
    }
    if (req.method === 'DELETE' && parts.length === 1) {
      const email = url.searchParams.get('email') ?? '';
      const r = svc.remove(user, email);
      if (r.ok) try { addEvent(ctx, { actor: 'owner', action: 'person_removed', detail: `${user.name} removed ${email.trim().toLowerCase()}.` }); } catch { /* the audit note never blocks */ }
      return reply(r);
    }
  }

  if (req.method === 'GET' && url.pathname === '/models') {
    const def = effectiveModel(readStored(ctx).defaultModel).replace(/^tfgateway\//, '');
    return json(res, 200, { default: def, models: await cachedModels() });
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    let n = 0;
    const push = (e: unknown) => res.write(`id: ${++n}\ndata: ${JSON.stringify(e)}\n\n`);
    push({ type: 'hello' });
    ctx.state.bus.add(push);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
    res.on('close', () => { clearInterval(beat); ctx.state.bus.delete(push); });
    return;
  }

  if (await workspaceRoute(ctx, { json, readBody, live: liveRuns, user }, req, res, url, parts)) return;

  if (req.method === 'GET' && url.pathname === '/cases') return json(res, 200, listCases());

  if (req.method === 'GET' && url.pathname === '/cases/inspect') {
    const dir = resolveInspectDir(repoRoot, url.searchParams.get('dir') ?? '');
    if (!dir) return json(res, 400, { error: 'dir must be an existing folder under samples/, cases/ or uploads/.' });
    return json(res, 200, await inspectCase(dir));
  }

  if (req.method === 'GET' && parts[0] === 'runs' && parts[1] && parts[2] === 'files' && parts.length === 4) {
    const name = parts[3]!;
    const type = Object.hasOwn(DOWNLOADS, name) ? DOWNLOADS[name] : undefined;
    const runDir = findRunDir(runsDir, parts[1], runs.get(parts[1])?.startedAt);
    const file = type && runDir ? path.join(runDir, name) : undefined;
    if (!type || !file || !existsSync(file)) return json(res, 404, { error: 'No such file for this run.' });
    res.writeHead(200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'x-content-type-options': 'nosniff' });
    return void res.end(readFileSync(file));
  }

  if (req.method === 'POST' && url.pathname === '/runs') {
    const body = await readBody(req);
    const dir = typeof body.caseDir === 'string' ? resolveCase(body.caseDir) : undefined;
    if (!dir) return json(res, 400, { error: 'caseDir must be an existing folder inside the Paylock repo.' });
    if (body.model !== undefined && (typeof body.model !== 'string' || !MODEL_RE.test(body.model) || body.model.includes('..'))) return json(res, 400, { error: 'model must be a model name from GET /models.' });
    let name: string | undefined;
    if (body.name !== undefined) {
      name = typeof body.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
      if (!name || name.length > NAME_MAX) return json(res, 400, { error: `name must be 1 to ${NAME_MAX} characters.` });
    }
    if (body.trigger !== undefined && !TRIGGERS.includes(body.trigger as RunTrigger)) return json(res, 400, { error: `trigger must be one of ${TRIGGERS.join(', ')}.` });
    const run = startRun(ctx, dir, { model: body.model, name, trigger: body.trigger as RunTrigger | undefined });
    return json(res, 202, { runId: run.id, model: run.model, name: name ?? defaultRunName(new Date(run.startedAt)) });
  }

  if (parts[0] === 'runs' && parts[1]) {
    const run = runs.get(parts[1]);
    if (!run && !(req.method === 'GET' && (parts[2] === 'result' || parts[2] === 'board') && findRunDir(runsDir, parts[1]))) return json(res, 404, { error: 'Unknown run.' });

    if (run && req.method === 'GET' && parts[2] === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      for (const ev of run.events) send(res, ev);
      const finished = run.events.some((e) => e.kind === 'done');
      if (finished) return void res.end();
      run.listeners.add(res);
      res.on('close', () => run.listeners.delete(res));
      return;
    }

    if (run && req.method === 'POST' && parts[2] === 'approvals') {
      const body = await readBody(req);
      const id = String(body.toolCallId ?? '');
      const slot = run.pending.get(id);
      if (!slot) return json(res, 404, { error: 'No approval is waiting for that tool call.' });
      const call = slot.req;
      const allow = body.decision === 'allow';
      const gated = call.name === 'release_payments' || call.name === 'update_vendor_bank';
      if (allow && gated && !canApprove(user.role)) return json(res, 403, { error: `Only an approver or the owner can approve ${call.name === 'release_payments' ? 'a payment release' : 'a bank detail change'}.` });
      const args = (call.args ?? {}) as { dualApproval?: unknown; decisionsHash?: unknown };
      const hash = typeof args.decisionsHash === 'string' ? args.decisionsHash : undefined;
      const dual = allow && call.name === 'release_payments' && args.dualApproval === true;
      const note = (e: { action: string; detail: string }) => { try { addEvent(ctx, { actor: 'approver', runId: run.id, ...e, ...(hash ? { hash } : {}) }); } catch { /* the audit note never blocks a decision */ } };
      if (dual && !slot.first) {
        slot.first = { id: user.id, name: user.name, email: user.email, at: ctx.now().toISOString() };
        note({ action: 'release_payments_first_signature', detail: `${user.name} signed release_payments. Waiting for a second approver.` });
        const ev: RunEvent = { kind: 'approvalSigned', runId: run.id, toolCallId: id, signer: { name: user.name, email: user.email } };
        run.events.push(ev);
        for (const l of run.listeners) send(l, ev);
        emit(ctx, { type: 'run.event', runId: run.id, event: ev });
        try { recordFirstSignature(ctx, run.id, id, { name: user.name, email: user.email }); } catch { /* the list view never blocks a decision */ }
        return json(res, 200, { ok: true, awaitingSecond: true, firstSigner: { name: user.name, email: user.email } });
      }
      if (dual && slot.first && slot.first.id === user.id) return json(res, 400, { error: `You already signed as ${user.name}. A different approver must sign next.` });
      run.pending.delete(id);
      note({ action: `${call.name}_${allow ? 'approved' : 'denied'}`, detail: dual && slot.first ? `${slot.first.name} and ${user.name} approved release_payments.` : `${user.name} ${allow ? 'approved' : 'rejected'} ${call.name}.` });
      const decision: ApprovalDecision =
        allow
          ? { status: 'allow' }
          : { status: 'deny', reason: String(body.reason ?? '').trim() || 'Denied by the reviewer.' };
      slot.resolve(decision);
      try { recordDecision(ctx, run.id, id, allow ? 'approved' : 'denied', user.name); } catch { /* the list view never blocks a decision */ }
      emit(ctx, { type: 'runs.changed' });
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && parts[2] === 'board') {
      const r = await runResult(runsDir, parts[1], run);
      if (!r.result) return json(res, 404, { error: 'No board yet. It appears when load_case succeeds.' });
      return json(res, 200, { runId: r.runId, stage: r.stage, finalisedBy: r.finalisedBy, result: r.result, overrides: r.overrides, payments: r.payments, vendors: r.vendors });
    }

    if (req.method === 'GET' && parts[2] === 'result') return json(res, 200, await runResult(runsDir, parts[1], run));
  }
  json(res, 404, { error: 'Not found.' });
}

export function startApi(port = API_PORT, opts: ApiOptions = {}) {
  let stopPoller: (() => void) | undefined;
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const runsDir = opts.runsDir ?? workspaceRunsDir(process.env, opts.dataDir);
  const ctx = makeCtx({ repoRoot, runsDir, ...(opts.dataDir ? { dataDir: opts.dataDir } : {}), ...opts.workspace }, (dir) => loadCase(dir));
  const svc = opts.auth === 'off' ? undefined : createAuthService({ dataDir: ctx.dataDir, env: ctx.env, workspaceName: () => readStored(ctx).workspaceName ?? 'Workspace', ...(opts.auth ?? {}) });
  try { expirePending(ctx); } catch { /* a fresh data dir has nothing to expire */ }
  const watch = setInterval(() => {
    if (ctx.state.bus.size) try { getIndex(ctx).sync(ctx, liveRuns()); } catch { /* the next list request retries */ }
  }, Number(ctx.env.PAYLOCK_INDEX_WATCH_MS ?? 2000));
  watch.unref();
  if (opts.pollInbox) stopPoller = startInboxPoller(ctx);
  const server = createServer((req, res) => {
    handle(req, res, repoRoot, runsDir, ctx, svc).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });
  server.on('close', () => { clearInterval(watch); ctx.state.index?.close(); stopPoller?.(); svc?.close(); });
  server.listen(port, '127.0.0.1', () => console.log(`Paylock agent API on http://127.0.0.1:${port}`));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  loadEnv();
  assertMailConfigured();
  startApi(apiPort(), { pollInbox: true });
}
