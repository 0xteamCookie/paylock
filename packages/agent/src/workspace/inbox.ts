// Forwarding inbox: reads supplier emails sent to the workspace address from Mailpit's HTTP API (default) or, with
// PAYLOCK_INBOX_SOURCE=folder, from the .eml files the inbound SMTP receiver saves. Matches the sender to a vendor, runs
// the core risk signals and flags the vendor on a bank-change request or a look-alike sender.
import { readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { acceptsRecipient, inboundDir, inboundDomain, inboundWorkspaces, workspaceAddress } from '../inboundConfig.js';
import { domainSimilarity, emailRiskSignals } from '../../../core/src/risk.js';
import type { InboxMessage, Vendor as CaseVendor, VendorWatchFlag } from '../../../core/src/types.js';
import { readVendorFlags, vendorFlagsFile, writeJsonFile } from '../../../mcp/src/workspaceData.js';
import { addEvent, readList, writeList, type WorkspaceCtx } from './ctx.js';
import { notify } from './notify.js';
import { activeCase } from './settings.js';
import type { InboxItem } from './types.js';

export const DEFAULT_INBOX_ADDRESS = 'ap@inbox.paylock.local';
export const DEFAULT_MAILPIT_URL = 'http://127.0.0.1:8025';
const MAX_ITEMS = 500;

export const inboxAddress = (ctx: WorkspaceCtx): string =>
  (ctx.env.PAYLOCK_INBOX_ADDRESS || (inboundDomain(ctx.env) ? workspaceAddress(ctx.env, inboundWorkspaces(ctx.env)[0]!) : DEFAULT_INBOX_ADDRESS)).trim().toLowerCase();
export const inboxSource = (ctx: WorkspaceCtx): 'mailpit' | 'folder' => (ctx.env.PAYLOCK_INBOX_SOURCE === 'folder' ? 'folder' : 'mailpit');
const mailpitUrl = (ctx: WorkspaceCtx): string => (ctx.env.PAYLOCK_MAILPIT_URL || DEFAULT_MAILPIT_URL).replace(/\/+$/, '');

interface Addr { Name?: string; Address?: string }
interface ListedMessage { ID: string; From?: Addr; To?: Addr[]; Cc?: Addr[]; Bcc?: Addr[]; ReplyTo?: Addr[]; Subject?: string; Created?: string }
interface MessageDetail extends ListedMessage { Text?: string; HTML?: string; ReturnPath?: string; Date?: string }

export function listInbox(ctx: WorkspaceCtx): InboxItem[] {
  return readList<InboxItem>(ctx, 'inbox.json').sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

async function getJson<T>(ctx: WorkspaceCtx, url: string): Promise<T> {
  const r = await ctx.fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`Mailpit answered ${r.status}`);
  return (await r.json()) as T;
}

const domainOf = (addr: string): string => addr.split('@')[1]?.toLowerCase() ?? '';
const sameOrSub = (a: string, b: string): boolean => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
const htmlToText = (h: string): string => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+\n/g, '\n');

/** The vendor a sender is, or imitates: same domain first, then a look-alike of a vendor's domain (sender or reply-to). */
export function matchVendor(vendors: CaseVendor[], fromDomain: string, replyDomain?: string): CaseVendor | undefined {
  const withDomain = vendors.filter((v) => v.emailDomain);
  const own = withDomain.find((v) => sameOrSub(fromDomain, v.emailDomain!.toLowerCase()));
  if (own) return own;
  return withDomain.find((v) => domainSimilarity(fromDomain, v.emailDomain!).lookalike)
    ?? (replyDomain ? withDomain.find((v) => domainSimilarity(replyDomain, v.emailDomain!).lookalike) : undefined);
}

function toInboxMessage(m: MessageDetail, authResults?: string): InboxMessage {
  const fromAddress = (m.From?.Address ?? '').toLowerCase();
  const reply = m.ReplyTo?.[0]?.Address;
  const text = (m.Text ?? (m.HTML ? htmlToText(m.HTML) : '')).trim();
  return {
    id: m.ID,
    from: m.From?.Name ? `${m.From.Name} <${fromAddress}>` : fromAddress,
    fromAddress,
    fromDomain: domainOf(fromAddress),
    ...(reply ? { replyTo: reply } : {}),
    ...(m.ReturnPath ? { returnPath: m.ReturnPath } : {}),
    date: m.Created ?? m.Date ?? '',
    subject: m.Subject ?? '',
    text,
    attachments: [],
    ...(authResults ? { authResults } : {}),
    source: { file: 'forwarding-inbox' },
  };
}

function upsertFlag(ctx: WorkspaceCtx, f: VendorWatchFlag): void {
  const flags = readVendorFlags(ctx.dataDir);
  const i = flags.findIndex((x) => x.vendorId === f.vendorId && x.code === f.code);
  if (i >= 0) flags[i] = f;
  else flags.push(f);
  writeJsonFile(vendorFlagsFile(ctx.dataDir), flags);
}

async function processMessage(ctx: WorkspaceCtx, vendors: CaseVendor[], items: InboxItem[], id: string, msg: InboxMessage, result: PollResult): Promise<void> {
  const vendor = matchVendor(vendors, msg.fromDomain, msg.replyTo ? domainOf(msg.replyTo.replace(/^.*</, '').replace(/>.*$/, '')) : undefined);
  const signals = emailRiskSignals(msg, vendor);
  const codes = [...new Set(signals.map((s) => s.code))];
  const wanted: { flag: VendorWatchFlag['code']; signal: string }[] = [];
  if (vendor && codes.includes('BANK_CHANGE_LANGUAGE')) wanted.push({ flag: 'BANK_CHANGE_REQUESTED', signal: 'BANK_CHANGE_LANGUAGE' });
  if (vendor && codes.includes('LOOKALIKE_DOMAIN')) wanted.push({ flag: 'LOOKALIKE_SENDER', signal: 'LOOKALIKE_DOMAIN' });

  for (const w of wanted) {
    const detailText = signals.find((s) => s.code === w.signal)?.detail ?? w.signal;
    upsertFlag(ctx, { vendorId: vendor!.vendorId, code: w.flag, since: msg.date || ctx.now().toISOString(), source: `Forwarded email from ${msg.fromAddress}: ${msg.subject}`.slice(0, 200), detail: detailText });
    addEvent(ctx, { actor: 'inbox', action: 'vendor_flagged', detail: `${vendor!.name} flagged (${w.flag}) from an email from ${msg.fromAddress}.` });
    await notify(ctx, {
      kind: 'vendor_flagged', vendorId: vendor!.vendorId, key: `vendor_flagged:${id}:${w.flag}`,
      title: `${vendor!.name} flagged`,
      body: w.flag === 'BANK_CHANGE_REQUESTED'
        ? `${vendor!.name}: a bank-change request came from ${msg.fromAddress}. Its payments will be held in the next run until the bank details are verified by phone.`
        : `${vendor!.name}: an email came from ${msg.fromAddress}, which looks like the vendor's domain but is not. Its payments will be held in the next run.`,
    });
    result.flagged++;
  }

  items.push({
    id: id, receivedAt: msg.date || ctx.now().toISOString(), from: msg.from,
    ...(msg.replyTo ? { replyTo: msg.replyTo } : {}), subject: msg.subject,
    ...(vendor ? { vendorId: vendor.vendorId } : {}), signals: codes,
    action: wanted.length ? 'vendor_flagged' : 'none',
    excerpt: msg.text.replace(/\s+/g, ' ').slice(0, 200),
  });
  result.processed++;
}

export interface PollResult { fetched: number; processed: number; flagged: number; error?: string }

/** One pass over Mailpit. Messages already in data/inbox.json are skipped, so it is safe to call as often as you like. */
export async function pollInbox(ctx: WorkspaceCtx): Promise<PollResult> {
  const result: PollResult = { fetched: 0, processed: 0, flagged: 0 };
  ctx.state.inbox.lastPollAt = ctx.now().toISOString();
  if (inboxSource(ctx) === 'folder') return pollFolder(ctx, result);
  let listed: ListedMessage[];
  try {
    listed = (await getJson<{ messages?: ListedMessage[] }>(ctx, `${mailpitUrl(ctx)}/api/v1/messages?limit=100`)).messages ?? [];
    delete ctx.state.inbox.lastError;
  } catch (e) {
    ctx.state.inbox.lastError = e instanceof Error ? e.message : String(e);
    return { ...result, error: ctx.state.inbox.lastError };
  }
  const to = inboxAddress(ctx);
  const known = new Set(readList<InboxItem>(ctx, 'inbox.json').map((i) => i.id));
  const fresh = listed
    .filter((m) => [...(m.To ?? []), ...(m.Cc ?? []), ...(m.Bcc ?? [])].some((a) => a.Address?.toLowerCase() === to))
    .filter((m) => !known.has(m.ID))
    .sort((a, b) => (a.Created ?? '').localeCompare(b.Created ?? ''));
  result.fetched = fresh.length;
  if (!fresh.length) return result;

  const vendors = (await activeCase(ctx))?.vendors ?? [];
  const items = readList<InboxItem>(ctx, 'inbox.json');
  for (const m of fresh) {
    let detail: MessageDetail;
    let auth: string | undefined;
    try {
      detail = { ...m, ...(await getJson<MessageDetail>(ctx, `${mailpitUrl(ctx)}/api/v1/message/${encodeURIComponent(m.ID)}`)) };
    } catch {
      continue; // try again on the next pass
    }
    try {
      const h = await getJson<Record<string, string[]>>(ctx, `${mailpitUrl(ctx)}/api/v1/message/${encodeURIComponent(m.ID)}/headers`);
      auth = h['Authentication-Results']?.[0];
    } catch { /* headers are optional */ }

    await processMessage(ctx, vendors, items, m.ID, toInboxMessage(detail, auth), result);
  }
  writeList(ctx, 'inbox.json', items.slice(-MAX_ITEMS));
  return result;
}

/** One pass over the inbound receiver's folder. A message is read once: its id is the file name without .eml. */
async function pollFolder(ctx: WorkspaceCtx, result: PollResult): Promise<PollResult> {
  const dir = inboundDir(ctx.env);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.eml')).sort();
    delete ctx.state.inbox.lastError;
  } catch (e) {
    ctx.state.inbox.lastError = e instanceof Error ? e.message : String(e);
    return { ...result, error: ctx.state.inbox.lastError };
  }
  const known = new Set(readList<InboxItem>(ctx, 'inbox.json').map((i) => i.id));
  const fresh = names.map((n) => n.slice(0, -4)).filter((id) => !known.has(id)).slice(0, 100);
  result.fetched = fresh.length;
  if (!fresh.length) return result;

  const vendors = (await activeCase(ctx))?.vendors ?? [];
  const items = readList<InboxItem>(ctx, 'inbox.json');
  const to = inboxAddress(ctx);
  for (const id of fresh) {
    let raw: Buffer;
    try {
      raw = readFileSync(path.join(dir, `${id}.eml`));
    } catch {
      continue;
    }
    const parsed = await simpleParser(raw).catch(() => undefined);
    if (!parsed) {
      renameSync(path.join(dir, `${id}.eml`), path.join(dir, `${id}.eml.bad`));
      continue;
    }
    const headerKeys = [...parsed.headers.keys()];
    const own = headerKeys.some((k) => k.startsWith('x-paylock-'));
    let envelopeTo: string[] = [];
    try {
      envelopeTo = (JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')) as { rcptTo?: string[] }).rcptTo ?? [];
    } catch { /* no envelope record: the headers decide */ }
    const addrs = (v: unknown): string[] => (Array.isArray(v) ? v : v ? [v] : []).flatMap((x) => (x as { value: { address?: string }[] }).value.map((a) => a.address?.toLowerCase() ?? ''));
    const mine = [...envelopeTo, ...addrs(parsed.to), ...addrs(parsed.cc)].some((a) => a === to || (ctx.env.PAYLOCK_INBOX_ADDRESS ? false : acceptsRecipient(ctx.env, a)));
    if (own || !mine) {
      renameSync(path.join(dir, `${id}.eml`), path.join(dir, `${id}.eml.skip`)); // our own mail, or not for this workspace
      continue;
    }
    const from = parsed.from?.value[0];
    const fromAddress = (from?.address ?? '').toLowerCase();
    const replyTo = parsed.replyTo?.value[0]?.address;
    const msg: InboxMessage = {
      id,
      from: from?.name ? `${from.name} <${fromAddress}>` : fromAddress,
      fromAddress,
      fromDomain: domainOf(fromAddress),
      ...(replyTo ? { replyTo } : {}),
      date: (parsed.date ?? ctx.now()).toISOString(),
      subject: parsed.subject ?? '',
      text: (parsed.text ?? (typeof parsed.html === 'string' ? htmlToText(parsed.html) : '')).trim(),
      attachments: [],
      // Authentication-Results is not read: the sender controls that header, and this receiver does not check SPF or DKIM.
      source: { file: 'forwarding-inbox' },
    };
    await processMessage(ctx, vendors, items, id, msg, result);
  }
  writeList(ctx, 'inbox.json', items.slice(-MAX_ITEMS));
  return result;
}

export function inboxIntervalMs(env: NodeJS.ProcessEnv): number {
  const s = Number(env.PAYLOCK_INBOX_POLL_SECONDS);
  return (Number.isFinite(s) && s > 0 ? s : 15) * 1000;
}

/** Polls on an interval until the returned function is called. A failed pass never throws. */
export function startInboxPoller(ctx: WorkspaceCtx): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await pollInbox(ctx);
    } catch (e) {
      ctx.state.inbox.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), inboxIntervalMs(ctx.env));
  t.unref();
  return () => clearInterval(t);
}
