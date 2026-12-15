// POST /connect/xero/sync: pull ready-to-pay bills from Xero and write a case folder loadCase reads as it is.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { dataDir } from './config.js';
import type { XeroClient } from './client.js';
import { buildCase, type BuildInput, type CaseSettings, type MasterEntry, type SourceRow, type XContact, type XCreditNote, type XInvoice, type XPayment } from './map.js';

export const MAX_ATTACH_BILLS = 15;
const MAX_ATTACH_BYTES = 5 * 1024 * 1024;
const HISTORY_MONTHS = 12;

export interface SourceFile {
  source: 'xero';
  tenantId: string;
  orgName: string;
  syncedAt: string;
  rows: SourceRow[];
}

export interface SyncResult {
  caseDir: string;
  bills: number;
  vendors: number;
  documents: number;
  inbox: number;
  skipped: { invoiceNumber: string; reason: string }[];
}

export interface SyncOpts {
  /** Folder under the repo where case folders go. */
  casesRoot: string;
  repoRoot: string;
  dataDir?: string;
  today?: () => Date;
  settings?: Partial<CaseSettings>;
  /** Record today's bank details for contacts Paylock has no record of, as verified. */
  adoptBank?: boolean;
  /** Only contacts whose AccountNumber starts with this tag (default env XERO_CONTACT_TAG). */
  contactTag?: string;
  fetch?: typeof fetch;
}

type Master = Record<string, MasterEntry>;

export function masterFile(dir = dataDir()): string {
  return path.join(dir, 'xero-bank-master.json');
}

export function readMaster(dir = dataDir()): Master {
  try {
    return JSON.parse(readFileSync(masterFile(dir), 'utf8')) as Master;
  } catch {
    return {};
  }
}

export function writeMaster(m: Master, dir = dataDir()): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(masterFile(dir), JSON.stringify(m, null, 2));
}

/** Workspace settings, from data/settings.json when the workspace API has written it, else defaults. */
export function caseSettings(dir: string, today: string, over: Partial<CaseSettings> = {}): CaseSettings {
  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    /* no settings yet */
  }
  const pick = (...keys: string[]) => keys.map((k) => stored[k]).find((v) => v !== undefined);
  const home = pick('homeCountry', 'home_country');
  const days = pick('newVendorDays', 'new_vendor_days');
  const lim = pick('newVendorLimit', 'new_vendor_limit');
  // Workspace settings hold minor units; policy.yaml takes major units.
  const limits = lim && typeof lim === 'object'
    ? Object.fromEntries(Object.entries(lim as Record<string, number>).filter(([, v]) => v > 0).map(([k, v]) => [k, v / 100]))
    : { GBP: 10000, EUR: 10000, USD: 12000 };
  return {
    homeCountry: typeof home === 'string' && home ? home : 'GB',
    newVendorDays: typeof days === 'number' ? days : 30,
    newVendorLimit: limits,
    runDate: today,
    ...over,
  };
}

const safeName = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'file';

async function chunked<T>(ids: string[], size: number, fn: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))));
  return out;
}

async function inboxFromMailpit(f: typeof fetch, base: string): Promise<string[]> {
  try {
    const list = await f(`${base}/api/v1/messages?limit=50`, { signal: AbortSignal.timeout(2000) });
    if (!list.ok) return [];
    const msgs = ((await list.json()) as { messages?: { ID: string }[] }).messages ?? [];
    const out: string[] = [];
    for (const m of msgs.slice(0, 50)) {
      const raw = await f(`${base}/api/v1/message/${encodeURIComponent(m.ID)}/raw`, { signal: AbortSignal.timeout(2000) });
      if (raw.ok) {
        const text = await raw.text();
        if (!/^X-Paylock-/im.test(text)) out.push(text); // skip Paylock's own supplier queries
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Forwarding inbox: Mailpit when it is running and has mail, else .eml files in data/xero-inbox. */
async function readInbox(dir: string, f: typeof fetch): Promise<string[]> {
  const fromMailpit = await inboxFromMailpit(f, process.env.PAYLOCK_MAILPIT_URL || 'http://127.0.0.1:8025');
  if (fromMailpit.length) return fromMailpit;
  const folder = path.join(dir, 'xero-inbox');
  if (!existsSync(folder)) return [];
  const { readdirSync } = await import('node:fs');
  return readdirSync(folder).filter((n) => n.endsWith('.eml')).sort().map((n) => readFileSync(path.join(folder, n), 'utf8'));
}

export async function syncXero(client: XeroClient, opts: SyncOpts): Promise<SyncResult> {
  const tk = await client.tokens();
  const dir = opts.dataDir ?? dataDir();
  const today = (opts.today?.() ?? new Date()).toISOString().slice(0, 10);
  const since = new Date(Date.parse(today) - HISTORY_MONTHS * 30 * 86_400_000);
  const sinceExpr = `DateTime(${since.getUTCFullYear()},${since.getUTCMonth() + 1},${since.getUTCDate()})`;

  const openBills = await client.getAll<XInvoice>('/Invoices', 'Invoices', { where: 'Type=="ACCPAY" AND Status=="AUTHORISED"', order: 'DueDate ASC' });
  const paidBills = await client.getAll<XInvoice>('/Invoices', 'Invoices', { where: `Type=="ACCPAY" AND Status=="PAID" AND Date>=${sinceExpr}` });
  const payments = await client.getAll<XPayment>('/Payments', 'Payments', { where: `PaymentType=="ACCPAYPAYMENT" AND Date>=${sinceExpr}` });
  const creditNotes = await client.getAll<XCreditNote>('/CreditNotes', 'CreditNotes', { where: 'Type=="ACCPAYCREDIT" AND Status=="AUTHORISED"' });

  const ids = new Set<string>();
  for (const b of [...openBills, ...paidBills]) if (b.Contact?.ContactID) ids.add(b.Contact.ContactID);
  for (const c of creditNotes) if (c.Contact?.ContactID) ids.add(c.Contact.ContactID);
  for (const p of payments) if (p.Invoice?.Contact?.ContactID) ids.add(p.Invoice.Contact.ContactID);
  const fetched = await chunked([...ids], 40, async (part) => (await client.get<{ Contacts?: XContact[] }>('/Contacts', { IDs: part.join(',') })).Contacts ?? []);
  // XERO_CONTACT_TAG limits the sync to contacts whose AccountNumber starts with the tag (e.g. the seeded "PL-" set).
  const tag = opts.contactTag ?? process.env.XERO_CONTACT_TAG ?? '';
  const contacts = tag ? fetched.filter((c) => (c.AccountNumber ?? '').startsWith(tag)) : fetched;
  if (tag) {
    const keep = new Set(contacts.map((c) => c.ContactID));
    const own = (id?: string) => !!id && keep.has(id);
    openBills.splice(0, openBills.length, ...openBills.filter((b) => own(b.Contact?.ContactID)));
    paidBills.splice(0, paidBills.length, ...paidBills.filter((b) => own(b.Contact?.ContactID)));
    payments.splice(0, payments.length, ...payments.filter((p) => own(p.Invoice?.Contact?.ContactID)));
    creditNotes.splice(0, creditNotes.length, ...creditNotes.filter((c) => own(c.Contact?.ContactID)));
  }

  const master = readMaster(dir);
  if (opts.adoptBank) {
    for (const c of contacts) if (!master[c.ContactID] && c.BankAccountDetails) master[c.ContactID] = { bank: c.BankAccountDetails, verifiedOn: today };
    writeMaster(master, dir);
  }

  const settings = caseSettings(dir, today, opts.settings);
  const input: BuildInput = { openBills, paidBills, payments, creditNotes, contacts, master, settings };
  const built = buildCase(input);

  const caseDir = path.join(opts.casesRoot, `xero-${(opts.today?.() ?? new Date()).toISOString().replace(/[-:T]/g, '').slice(0, 14)}`);
  mkdirSync(path.join(caseDir, 'invoices'), { recursive: true });
  mkdirSync(path.join(caseDir, 'inbox'), { recursive: true });
  for (const [name, text] of Object.entries(built.files)) writeFileSync(path.join(caseDir, name), text);

  let documents = 0;
  for (const row of built.rows.slice(0, MAX_ATTACH_BILLS)) {
    const bill = openBills.find((b) => b.InvoiceID === row.invoiceId);
    if (!bill?.HasAttachments) continue;
    const list = await client.get<{ Attachments?: { FileName: string; ContentLength?: number }[] }>(`/Invoices/${row.invoiceId}/Attachments`);
    for (const a of list.Attachments ?? []) {
      if ((a.ContentLength ?? 0) > MAX_ATTACH_BYTES) continue;
      const data = await client.request<Buffer>('GET', `/Invoices/${row.invoiceId}/Attachments/${encodeURIComponent(a.FileName)}`, { raw: true });
      writeFileSync(path.join(caseDir, 'invoices', `${safeName(row.invoiceNumber)}__${safeName(a.FileName)}`), data);
      documents++;
    }
  }

  const mails = await readInbox(dir, opts.fetch ?? fetch);
  mails.forEach((m, i) => writeFileSync(path.join(caseDir, 'inbox', `${String(i + 1).padStart(2, '0')}-forwarded.eml`), m));

  const source: SourceFile = { source: 'xero', tenantId: tk.tenantId, orgName: tk.tenantName, syncedAt: new Date().toISOString(), rows: built.rows };
  writeFileSync(path.join(caseDir, 'source.json'), JSON.stringify(source, null, 2));
  client.store.update({ lastSync: source.syncedAt });

  return { caseDir: path.relative(opts.repoRoot, caseDir).split(path.sep).join('/'), bills: built.rows.length, vendors: built.vendorCount, documents, inbox: mails.length, skipped: built.skipped };
}
