// HTTP routes for the Xero connector, mounted from api.ts with one call:
//   GET  /connect/xero             redirect to Xero to sign in
//   GET  /connect/xero/callback    store tokens, show a "connected" page
//   GET  /connect/xero/status      {configured, connected, orgName, tenantId, lastSync}; never tokens
//   POST /connect/xero/disconnect  forget the connection
//   POST /connect/xero/sync        {adoptBank?} -> {caseDir, bills, vendors, ...}; start a run on caseDir with POST /runs
//   POST /connect/xero/writeback   {runId, caseDir} retry the write-back of a finished run
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as path from 'node:path';
import { tokenStore, xeroCreds, XeroError } from './config.js';
import { XeroClient } from './client.js';
import { authorizeUrl, consumeState, createState } from './oauth.js';
import { syncXero } from './sync.js';
import { writeBackRun } from './writeback.js';

export interface XeroRouteCtx {
  repoRoot: string;
  runsDir: string;
  client?: XeroClient;
}

export function makeClient(): XeroClient {
  return new XeroClient({ store: tokenStore(), creds: () => xeroCreds() });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function page(res: ServerResponse, status: number, title: string, text: string): void {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto"><h1>${esc(title)}</h1><p>${esc(text)}</p></body>`);
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function fail(res: ServerResponse, e: unknown): void {
  if (e instanceof XeroError) {
    const status = e.code === 'not_configured' ? 503 : e.code === 'not_connected' ? 409 : e.code === 'rate_limited' || e.code === 'daily_limit' ? 429 : 502;
    return json(res, status, { error: e.message, code: e.code });
  }
  json(res, 500, { error: 'The Xero request failed.' });
}

/** Returns true when the request was a Xero route and has been answered. */
export async function handleXero(req: IncomingMessage, res: ServerResponse, url: URL, ctx: XeroRouteCtx): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/connect/xero' && !p.startsWith('/connect/xero/')) return false;
  const client = ctx.client ?? makeClient();
  try {
    if (req.method === 'GET' && p === '/connect/xero') {
      res.writeHead(302, { location: authorizeUrl(xeroCreds(), createState()), 'cache-control': 'no-store' }).end();
      return true;
    }
    if (req.method === 'GET' && p === '/connect/xero/callback') {
      const err = url.searchParams.get('error');
      if (err) page(res, 400, 'Xero was not connected', 'Xero did not give access. Close this tab and try again.');
      else if (!consumeState(url.searchParams.get('state')) || !url.searchParams.get('code')) page(res, 400, 'Xero was not connected', 'This sign-in link is not valid or has expired. Start again from Paylock.');
      else {
        const t = await client.connect(url.searchParams.get('code')!);
        page(res, 200, 'Xero is connected', `Paylock can now read bills from ${t.tenantName || 'your organisation'}. You can close this tab.`);
      }
      return true;
    }
    if (req.method === 'GET' && p === '/connect/xero/status') {
      let configured = true;
      try {
        xeroCreds();
      } catch {
        configured = false;
      }
      const t = client.store.read();
      json(res, 200, { configured, connected: !!t, orgName: t?.tenantName ?? null, tenantId: t?.tenantId ?? null, lastSync: t?.lastSync ?? null });
      return true;
    }
    if (req.method === 'POST' && p === '/connect/xero/disconnect') {
      await client.disconnect();
      json(res, 200, { ok: true });
      return true;
    }
    if (req.method === 'POST' && p === '/connect/xero/sync') {
      const b = await body(req);
      const r = await syncXero(client, { casesRoot: path.join(ctx.repoRoot, 'uploads', 'xero'), repoRoot: ctx.repoRoot, adoptBank: b.adoptBank === true });
      json(res, 200, r);
      return true;
    }
    if (req.method === 'POST' && p === '/connect/xero/writeback') {
      const b = await body(req);
      const abs = typeof b.caseDir === 'string' ? path.resolve(ctx.repoRoot, b.caseDir) : '';
      const rel = path.relative(ctx.repoRoot, abs);
      if (!abs || rel.startsWith('..') || path.isAbsolute(rel) || typeof b.runId !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(b.runId)) {
        json(res, 400, { error: 'Send runId and a caseDir inside the Paylock repo.' });
        return true;
      }
      const r = await writeBackRun(client, { caseDir: abs, runId: b.runId, runsDir: ctx.runsDir });
      json(res, r ? 200 : 404, r ?? { error: 'That run did not come from Xero, or it has no decisions yet.' });
      return true;
    }
  } catch (e) {
    fail(res, e);
    return true;
  }
  json(res, 404, { error: 'Not found.' });
  return true;
}

/** Called by the agent API when a run ends. Does nothing for runs that did not come from Xero. Never throws. */
export async function xeroAfterRun(caseDir: string, runId: string, runsDir: string, client?: XeroClient): Promise<void> {
  try {
    const { readSource } = await import('./writeback.js');
    if (!readSource(caseDir)) return;
    await writeBackRun(client ?? makeClient(), { caseDir, runId, runsDir });
  } catch (e) {
    console.error(`Xero write-back for run ${runId} failed: ${e instanceof XeroError ? e.message : 'unexpected error'}`);
  }
}
