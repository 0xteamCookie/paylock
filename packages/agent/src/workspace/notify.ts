// Notices: always in the app; by email (Resend, or Mailpit SMTP in dev) to settings.notify.email; to Slack when a webhook is set and
// settings.notify.slack is on. The channels a notice really used are recorded on it.
import { randomBytes } from 'node:crypto';
import { readDecisions } from '../../../mcp/src/gate.js';
import { renderEmail } from '../../../mcp/src/emailLayout.js';
import { Store } from '../../../mcp/src/store.js';
import path from 'node:path';
import { defaultRunName, emit, readList, writeList, type WorkspaceCtx } from './ctx.js';
import { readMeta } from './runs.js';
import { readStored } from './settings.js';
import type { Notice } from './types.js';

type Stored = Notice & { key?: string };

export function publicUrl(ctx: WorkspaceCtx): string {
  return (ctx.env.PAYLOCK_PUBLIC_URL || 'http://localhost:5183').replace(/\/+$/, '');
}

export const runLink = (ctx: WorkspaceCtx, runId: string): string => `${publicUrl(ctx)}/runs/${runId}`;

export function listNotices(ctx: WorkspaceCtx): Notice[] {
  return readList<Stored>(ctx, 'notifications.json')
    .map(({ key: _k, ...n }) => n)
    .sort((a, b) => b.at.localeCompare(a.at));
}

export function markRead(ctx: WorkspaceCtx, id: string): Notice | undefined {
  const all = readList<Stored>(ctx, 'notifications.json');
  const n = all.find((x) => x.id === id);
  if (!n) return undefined;
  n.read = true;
  writeList(ctx, 'notifications.json', all);
  const { key: _k, ...out } = n;
  return out;
}

const CTA: Record<Notice['kind'], string> = { run_ready: 'Review and sign', watchdog: 'Review the run', payout_failed: 'See the reasons', vendor_flagged: 'Open Paylock' };
const LABEL: Record<Notice['kind'], string> = { run_ready: 'Ready to sign', watchdog: 'Watchdog', payout_failed: 'Payout failed', vendor_flagged: 'Vendor flagged' };

/** The notice as a branded mail. The link at the end of the plain text becomes a button. */
export function noticeHtml(ctx: WorkspaceCtx, n: { kind: Notice['kind']; title: string; body: string; runId?: string }): string {
  const base = publicUrl(ctx);
  const plainLink = n.runId ? runLink(ctx, n.runId) : '';
  let text = n.body;
  if (plainLink && text.includes(plainLink)) {
    const before = text.split(plainLink)[0]!;
    const i = before.lastIndexOf('. ');
    text = i >= 0 ? before.slice(0, i + 1) : before.replace(/[:\s]+$/, '');
  }
  return renderEmail({
    label: LABEL[n.kind], preheader: text, heading: n.title, paragraphs: [text],
    button: { label: CTA[n.kind], url: n.runId ? `${base}/app/runs/${n.runId}` : `${base}/app` },
    why: 'You got this because your address is on the notification list in Paylock settings.',
  });
}

/** Writes one notice and sends it on every channel that is on. A notice with the same key is not written twice. */
export async function notify(ctx: WorkspaceCtx, n: { kind: Notice['kind']; title: string; body: string; runId?: string; vendorId?: string; key: string }): Promise<Notice | undefined> {
  if (readList<Stored>(ctx, 'notifications.json').some((x) => x.key === n.key)) return undefined;
  const s = readStored(ctx);
  const channels = ['in_app'];
  const to = s.notify?.email ?? (ctx.env.PAYLOCK_NOTIFY_EMAIL ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  if (to.length) {
    try {
      await ctx.sendMail({ to, subject: n.title, text: n.body, html: noticeHtml(ctx, n) });
      channels.push('email');
    } catch { /* the mail service is down: the in-app notice still stands */ }
  }
  const hook = ctx.env.SLACK_WEBHOOK_URL;
  if (hook && s.notify?.slack === true) {
    try {
      const r = await ctx.fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: n.body }), signal: AbortSignal.timeout(5000) });
      if (r.ok) channels.push('slack');
    } catch { /* Slack is optional */ }
  }
  const notice: Stored = {
    id: `n_${randomBytes(6).toString('hex')}`, at: ctx.now().toISOString(), kind: n.kind, title: n.title, body: n.body,
    ...(n.runId ? { runId: n.runId } : {}), ...(n.vendorId ? { vendorId: n.vendorId } : {}), read: false, channels, key: n.key,
  };
  const all = readList<Stored>(ctx, 'notifications.json');
  all.push(notice);
  writeList(ctx, 'notifications.json', all.slice(-500));
  const { key: _k, ...out } = notice;
  emit(ctx, { type: 'notification', notice: out });
  emit(ctx, { type: 'notifications.changed' });
  return out;
}

function runName(ctx: WorkspaceCtx, runId: string): string {
  const meta = readMeta(path.join(ctx.runsDir, runId));
  return meta.name ?? defaultRunName(meta.startedAt ? new Date(meta.startedAt) : ctx.now());
}

export async function noticeRunReady(ctx: WorkspaceCtx, runId: string): Promise<void> {
  const dec = readDecisions(path.join(ctx.runsDir, runId));
  const rows = dec?.result.decisions ?? [];
  const held = rows.filter((d) => d.decision === 'HOLD').length;
  const name = runName(ctx, runId);
  await notify(ctx, {
    kind: 'run_ready', runId, key: `run_ready:${runId}`,
    title: `${name} is ready to sign`,
    body: `${name}: ${rows.length} payments, ${held} held. Review and sign: ${runLink(ctx, runId)}`,
  });
}

export async function noticeWatchdog(ctx: WorkspaceCtx, runId: string): Promise<void> {
  const name = runName(ctx, runId);
  await notify(ctx, {
    kind: 'watchdog', runId, key: `watchdog:${runId}`,
    title: `${name} was finalised by the watchdog`,
    body: `${name}: the agent did not finish in time, so decisions were written from the code checks only. Review: ${runLink(ctx, runId)}`,
  });
}

export async function noticePayoutsFailed(ctx: WorkspaceCtx, runId: string): Promise<void> {
  if (!Store.exists(runId, ctx.runsDir)) return;
  const store = new Store(runId, ctx.runsDir);
  let failed: number;
  try {
    failed = store.allPayouts().filter((p) => p.status === 'FAILED').length;
  } finally {
    store.db.close();
  }
  if (!failed) return;
  const name = runName(ctx, runId);
  await notify(ctx, {
    kind: 'payout_failed', runId, key: `payout_failed:${runId}`,
    title: `${failed} payout${failed === 1 ? '' : 's'} failed in ${name}`,
    body: `${name}: ${failed} payout${failed === 1 ? '' : 's'} failed. See the reasons: ${runLink(ctx, runId)}`,
  });
}
