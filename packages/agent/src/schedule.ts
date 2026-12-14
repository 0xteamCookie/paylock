// TrueForge schedules: a schedule starts the Paylock agent on a case with the normal prompt. Nobody is attached
// to a scheduled session, so it runs until the release_payments approval card and waits there.

import * as path from 'node:path';
import { buildTaskText, newRunId } from './runCase.js';
import { chosenModel, ensureAgentForModel } from './setup.js';
import { TRUEFORGE_URL } from './startTrueForge.js';
import { TrueForgeHttpError, rec, type TrueForgeClient } from './trueforgeClient.js';

export interface ScheduleSpec {
  caseDir: string;
  /** 5-field cron in `timezone`. Ignored when onceInMinutes is set. */
  cron?: string;
  timezone?: string;
  model?: string;
  /** One-off for demos: fire at the first minute at least this many minutes from now (UTC). */
  onceInMinutes?: number;
  now?: Date;
}

export interface ScheduleResult {
  id: string;
  name: string;
  agent: string;
  cron: string;
  timezone: string;
  runId: string;
  created: boolean;
  fireAt?: Date;
  url: string;
}

export const DEFAULT_CRON = '0 9 * * 1';

export function scheduleName(caseDir: string, once: boolean): string {
  const base = path.basename(path.resolve(caseDir)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'case';
  return `paylock-${base}${once ? '-once' : ''}`.slice(0, 64).replace(/-+$/, '');
}

/** A cron that matches one minute: "M H D Mon *" in UTC. It repeats yearly, so delete the schedule after the demo. */
export function onceCron(minutes: number, now = new Date()): { cron: string; fireAt: Date } {
  const fireAt = new Date(Math.ceil((now.getTime() + minutes * 60_000) / 60_000) * 60_000);
  return { cron: `${fireAt.getUTCMinutes()} ${fireAt.getUTCHours()} ${fireAt.getUTCDate()} ${fireAt.getUTCMonth() + 1} *`, fireAt };
}

export async function findSchedule(tf: TrueForgeClient, name: string): Promise<string | undefined> {
  let token: string | undefined;
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ limit: '25' });
    if (token) q.set('page_token', token);
    const { status, data } = await tf.http('GET', `/api/v1/schedules?${q}`);
    if (status !== 200) throw new TrueForgeHttpError(`List schedules failed (${status})`, status, data);
    const rows = rec(data).data;
    const hit = (Array.isArray(rows) ? (rows as { id: string; name: string }[]) : []).find((r) => r.name === name);
    if (hit) return hit.id;
    const next = rec(rec(data).pagination).next_page_token;
    if (typeof next !== 'string' || !next) return undefined;
    token = next;
  }
  return undefined;
}

/** Create the schedule; a schedule with the same name is replaced. */
export async function upsertSchedule(tf: TrueForgeClient, spec: ScheduleSpec): Promise<ScheduleResult> {
  const caseDir = path.resolve(spec.caseDir);
  const once = spec.onceInMinutes !== undefined;
  const timezone = once ? 'UTC' : (spec.timezone ?? 'UTC');
  const o = once ? onceCron(spec.onceInMinutes!, spec.now) : undefined;
  const cron = o?.cron ?? spec.cron ?? DEFAULT_CRON;
  const agent = await ensureAgentForModel(chosenModel(spec.model), tf);
  const runId = newRunId();
  // The run id is fixed here, so a schedule fires with the same id each time; the board for it is rewritten per run.
  const manifest = { task: buildTaskText(caseDir, runId, []), cron, timezone, status: 'active' };
  const name = scheduleName(caseDir, once);
  const existing = await findSchedule(tf, name);
  // A schedule's agent cannot be changed by PUT, so an existing one is replaced.
  if (existing) {
    const d = await tf.http('DELETE', `/api/v1/schedules/${encodeURIComponent(existing)}`);
    if (d.status < 200 || d.status >= 300) throw new TrueForgeHttpError(`Replace schedule failed (${d.status}): ${JSON.stringify(d.data)}`, d.status, d.data);
  }
  const r = await tf.http('POST', '/api/v1/schedules', { agent_name: agent, name, manifest });
  if (r.status < 200 || r.status >= 300) throw new TrueForgeHttpError(`Create schedule failed (${r.status}): ${JSON.stringify(r.data)}`, r.status, r.data);
  const id = String(rec(rec(r.data).data).id ?? rec(r.data).id ?? '');
  if (!id) throw new Error('TrueForge returned no schedule id');
  return { id, name, agent, cron, timezone, runId, created: !existing, ...(o ? { fireAt: o.fireAt } : {}), url: `${TRUEFORGE_URL}/schedules/${id}` };
}

/** Runs of a schedule, newest first, with the session each one started. */
export async function listScheduleRuns(tf: TrueForgeClient, id: string): Promise<{ id: string; status: string; sessionId: string | null; reason: string | null }[]> {
  const { status, data } = await tf.http('GET', `/api/v1/schedules/${encodeURIComponent(id)}/runs?limit=25`);
  if (status !== 200) throw new TrueForgeHttpError(`List schedule runs failed (${status})`, status, data);
  const rows = rec(data).data;
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const x = rec(r);
    return { id: String(x.id), status: String(x.status), sessionId: (x.session_id as string | null) ?? null, reason: (x.reason as string | null) ?? null };
  });
}
