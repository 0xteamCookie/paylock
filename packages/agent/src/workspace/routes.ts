// The workspace routes: GET /workspace, /runs, /runs/:id, /runs/:id/payouts, /payouts, /audit, /vendors, /inbox, /notifications,
// POST /notifications/:id/read, GET and PUT /settings. See the contract in types.ts. Returns false when the path is not ours.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { RUN_ID_RE } from '../../../mcp/src/store.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { WorkspaceCtx } from './ctx.js';
import { inboxAddress, DEFAULT_MAILPIT_URL } from './inbox.js';
import { listApprovals } from './approvals.js';
import { listAudit, listInboxPage, listNoticesPage, listPayouts, listRuns, listVendorsPage } from './list.js';
import { markRead } from './notify.js';
import { BadQuery } from './paging.js';
import type { LiveRun } from './runs.js';
import { activeSource, readSettings, sourceDir, updateSettings, validatePatch } from './settings.js';
import type { Ccy, Connection, CurrentUser, Workspace } from './types.js';

export interface RouteHelpers {
  json(res: ServerResponse, status: number, body: unknown): void;
  readBody(req: IncomingMessage): Promise<Record<string, unknown>>;
  live(): Map<string, LiveRun>;
  user: CurrentUser;
}

const RAIL_KEYS: Record<string, string[]> = {
  cashfree: ['CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET'],
  wise: ['WISE_SANDBOX_TOKEN'],
  increase: ['INCREASE_API_KEY'],
  airwallex: ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY'],
};

async function connections(ctx: WorkspaceCtx): Promise<Connection[]> {
  const s = await readSettings(ctx);
  const out: Connection[] = [];

  const src = activeSource(ctx);
  const dir = sourceDir(ctx, src);
  out.push({ kind: 'accounting', provider: 'files', status: dir && existsSync(dir) ? 'connected' : 'not_connected', detail: src });

  let mailbox: Connection;
  try {
    const r = await ctx.fetch(`${(ctx.env.PAYLOCK_MAILPIT_URL || DEFAULT_MAILPIT_URL).replace(/\/+$/, '')}/api/v1/info`, { signal: AbortSignal.timeout(1500) });
    mailbox = r.ok
      ? { kind: 'mailbox', provider: 'forward', status: 'connected', detail: `${inboxAddress(ctx)}${ctx.state.inbox.lastPollAt ? `, last checked ${ctx.state.inbox.lastPollAt}` : ''}` }
      : { kind: 'mailbox', provider: 'forward', status: 'error', detail: `Mailpit answered ${r.status}` };
  } catch {
    mailbox = { kind: 'mailbox', provider: 'forward', status: 'not_connected', detail: `${inboxAddress(ctx)}: Mailpit is not running` };
  }
  out.push(mailbox);

  const byRail = new Map<string, Ccy[]>();
  for (const [c, rail] of Object.entries(s.railsByCurrency) as [Ccy, string][]) byRail.set(rail, [...(byRail.get(rail) ?? []), c]);
  for (const [rail, ccys] of byRail) {
    const missing = (RAIL_KEYS[rail] ?? []).filter((k) => !ctx.env[k]);
    out.push({ kind: 'rail', provider: rail, status: missing.length ? 'error' : 'connected', detail: missing.length ? `${ccys.join(', ')}: keys missing` : ccys.join(', ') });
  }

  out.push({ kind: 'notify', provider: 'email', status: s.notify.email.length ? 'connected' : 'not_connected', detail: s.notify.email.join(', ') || undefined });
  out.push({ kind: 'notify', provider: 'slack', status: ctx.env.SLACK_WEBHOOK_URL && s.notify.slack ? 'connected' : 'not_connected' });
  return out.map((c) => (c.detail === undefined ? { kind: c.kind, provider: c.provider, status: c.status } : c));
}

async function workspace(ctx: WorkspaceCtx): Promise<Workspace> {
  const s = await readSettings(ctx);
  return { name: s.workspaceName, demo: s.demo, homeCountry: s.homeCountry, countryPacks: s.countryPacks, connections: await connections(ctx) };
}

export async function workspaceRoute(ctx: WorkspaceCtx, h: RouteHelpers, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]): Promise<boolean> {
  const get = req.method === 'GET';
  const [a, b, c] = parts;

  if (get && url.pathname === '/me') return h.json(res, 200, { ...h.user, workspace: (await readSettings(ctx)).workspaceName }), true;
  if (get && url.pathname === '/workspace') return h.json(res, 200, await workspace(ctx)), true;
  if (get && ['/runs', '/payouts', '/audit', '/approvals', '/vendors', '/inbox', '/notifications'].includes(url.pathname) || (get && a === 'runs' && b && (parts.length === 2 || (c === 'payouts' && parts.length === 3)))) {
    const p = url.searchParams;
    const live = h.live();
    try {
      switch (a) {
        case 'runs':
          if (b && parts.length === 2) {
            const one = listRuns(ctx, live, new URLSearchParams({ ids: b, format: 'array' }));
            const hit = Array.isArray(one) ? one[0] : one.items[0];
            return h.json(res, hit ? 200 : 404, hit ?? { error: 'Unknown run.' }), true;
          }
          if (b) {
            if (!RUN_ID_RE.test(b) || !existsSync(path.join(ctx.runsDir, b))) return h.json(res, 404, { error: 'Unknown run.' }), true;
            return h.json(res, 200, listPayouts(ctx, live, p, b)), true;
          }
          return h.json(res, 200, listRuns(ctx, live, p)), true;
        case 'payouts': return h.json(res, 200, listPayouts(ctx, live, p)), true;
        case 'approvals': return h.json(res, 200, listApprovals(ctx, p)), true;
        case 'audit': return h.json(res, 200, listAudit(ctx, live, p)), true;
        case 'vendors': return h.json(res, 200, await listVendorsPage(ctx, live, p)), true;
        case 'inbox': return h.json(res, 200, listInboxPage(ctx, live, p)), true;
        default: return h.json(res, 200, listNoticesPage(ctx, live, p)), true;
      }
    } catch (e) {
      if (e instanceof BadQuery) return h.json(res, 400, { error: e.message }), true;
      throw e;
    }
  }
  if (req.method === 'POST' && a === 'notifications' && b && c === 'read' && parts.length === 3) {
    const n = markRead(ctx, b);
    return h.json(res, n ? 200 : 404, n ?? { error: 'Unknown notification.' }), true;
  }
  if (get && url.pathname === '/settings') return h.json(res, 200, await readSettings(ctx)), true;
  if (req.method === 'PUT' && url.pathname === '/settings') {
    if (h.user.role === 'clerk') return h.json(res, 403, { error: 'Only an owner or approver can change settings.' }), true;
    const { patch, error } = validatePatch(ctx, await h.readBody(req));
    if (error || !patch) return h.json(res, 400, { error }), true;
    updateSettings(ctx, patch);
    return h.json(res, 200, await readSettings(ctx)), true;
  }
  return false;
}
