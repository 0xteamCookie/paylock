// Shared context for the workspace routes, inbox poller and notifications. Everything outside the process is injectable.
import path from 'node:path';
import { sendNoticeMail } from '../../../mcp/src/mail.js';
import { dataDir as defaultDataDir, readJsonFile, writeJsonFile } from '../../../mcp/src/workspaceData.js';
import type { CaseInput } from '../../../core/src/types.js';

export interface MailMessage { to: string[]; subject: string; text: string; html?: string }

export interface WorkspaceCtx {
  repoRoot: string;
  runsDir: string;
  dataDir: string;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  sendMail(m: MailMessage): Promise<void>;
  now(): Date;
  /** Loads the case folder behind the vendor master. Cached by the caller. */
  loadCase(dir: string): Promise<CaseInput>;
  state: {
    caseCache?: { dir: string; at: number; input: CaseInput };
    inbox: { lastPollAt?: string; lastError?: string };
    /** Set when this process wrote a data file, so the next list request re-reads it. */
    dirty?: boolean;
    bus: Set<(e: WorkspaceEvent2) => void>;
    index?: import('./db.js').WorkspaceDb;
  };
}

export function makeCtx(o: { repoRoot: string; runsDir: string } & Partial<Omit<WorkspaceCtx, 'repoRoot' | 'runsDir' | 'state'>>, load: WorkspaceCtx['loadCase']): WorkspaceCtx {
  return {
    dataDir: o.dataDir ?? defaultDataDir(),
    env: o.env ?? process.env,
    fetch: o.fetch ?? globalThis.fetch,
    sendMail: o.sendMail ?? ((m) => sendNoticeMail(m)),
    now: o.now ?? (() => new Date()),
    loadCase: o.loadCase ?? load,
    repoRoot: o.repoRoot,
    runsDir: o.runsDir,
    state: { inbox: {}, bus: new Set() },
  };
}

/** What GET /events carries: run events, approval and notification pushes, and `<list>.changed` invalidations. */
export type WorkspaceEvent2 =
  | { type: 'run.event'; runId: string; event: unknown }
  | { type: 'approval.changed'; approval: unknown }
  | { type: 'notification'; notice: unknown }
  | { type: `${'runs' | 'payouts' | 'audit' | 'approvals' | 'vendors' | 'inbox' | 'notifications'}.changed` };
export function emit(ctx: WorkspaceCtx, e: WorkspaceEvent2): void {
  for (const f of ctx.state.bus) {
    try { f(e); } catch { /* a dead stream never blocks the others */ }
  }
}

export const file = (ctx: WorkspaceCtx, name: string): string => path.join(ctx.dataDir, name);
export function readList<T>(ctx: WorkspaceCtx, name: string): T[] {
  const v = readJsonFile<unknown>(file(ctx, name), []);
  return Array.isArray(v) ? (v as T[]) : [];
}
export function writeList(ctx: WorkspaceCtx, name: string, v: unknown[]): void {
  writeJsonFile(file(ctx, name), v);
  ctx.state.dirty = true;
}

export interface WorkspaceEvent { at: string; actor: string; action: string; runId?: string; detail: string; hash?: string }
export function addEvent(ctx: WorkspaceCtx, e: Omit<WorkspaceEvent, 'at'>): void {
  const all = readList<WorkspaceEvent>(ctx, 'events.json');
  all.push({ at: ctx.now().toISOString(), ...e });
  writeList(ctx, 'events.json', all.slice(-2000));
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (d: Date): string => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
export const defaultRunName = (d: Date): string => `Supplier run · ${shortDate(d)}`;
