// npm run xero:seed / xero:reset-seed: put the demo set into the connected Xero org, or void it again.
// Idempotent: seeded records carry the "PL-" tag, and anything already there is left alone.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { formatBankDetails } from './bankDetails.js';
import type { XeroClient } from './client.js';
import { dataDir, XeroError } from './config.js';
import { BILLS, bankChangeEmail, CREDIT_NOTES, INBOX_ADDRESS, TAG, VENDORS, type SeedBill } from './seedData.js';
import { readMaster, writeMaster } from './sync.js';

interface XC { ContactID: string; Name?: string; AccountNumber?: string; ContactStatus?: string; BankAccountDetails?: string }
interface XI { InvoiceID: string; InvoiceNumber?: string; Reference?: string; Status?: string; HasAttachments?: boolean }
interface XCN { CreditNoteID: string; CreditNoteNumber?: string; Status?: string }
interface XP { PaymentID: string; Status?: string; Invoice?: { InvoiceID?: string } }

export interface SeedOpts {
  today?: Date;
  dir?: string;
  log?: (line: string) => void;
  /** Send the bank-change email here (SMTP). Default 127.0.0.1:1025, the Mailpit of `npm run mailpit`. */
  smtp?: { host: string; port: number } | false;
}

const day = (d: Date, ago: number): string => new Date(d.getTime() - ago * 86_400_000).toISOString().slice(0, 10);

async function simpleInvoicePdf(b: SeedBill, vendor: string, issued: string): Promise<{ data: Buffer; name: string; type: string }> {
  const lines = [`Invoice ${b.number}`, `From: ${vendor}`, `Issued: ${issued}`, `Description: ${b.note}`, `Total due: ${b.currency} ${b.amount.toFixed(2)}`, 'Payment terms: 30 days'];
  try {
    const { default: PDFDocument } = await import('pdfkit');
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((r) => doc.on('end', () => r()));
    doc.fontSize(20).text(lines[0]!).moveDown();
    doc.fontSize(12);
    for (const l of lines.slice(1)) doc.text(l).moveDown(0.4);
    doc.end();
    await done;
    return { data: Buffer.concat(chunks), name: `${b.number}.pdf`, type: 'application/pdf' };
  } catch {
    return { data: Buffer.from(lines.join('\n') + '\n'), name: `${b.number}.txt`, type: 'text/plain' };
  }
}

async function sendEmail(raw: string, smtp: { host: string; port: number }): Promise<boolean> {
  try {
    const nodemailer = (await import('nodemailer')).default;
    const t = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: false, ignoreTLS: true, connectionTimeout: 2000, greetingTimeout: 2000, socketTimeout: 4000 });
    await t.sendMail({ envelope: { from: 'billing@tallis-analytics.example', to: [INBOX_ADDRESS] }, raw });
    return true;
  } catch {
    return false;
  }
}

/** Account number for the nth generation of a seed contact: PL-HF, PL-HF2, PL-HF3. */
export const genTag = (t: string, gen: number): string => (gen ? `${t}${gen + 1}` : t);

/** Legal name for the nth generation: the long legal form first, then a numbered suffix. */
export function genName(name: string, gen: number): string {
  if (!gen) return name;
  const long = name.replace(/ Ltd$/, ' Limited').replace(/ Inc$/, ', Inc.').replace(/ GmbH$/, ' GmbH & Co. KG');
  return gen === 1 && long !== name ? long : `${long} (${gen})`;
}

export async function seedXero(client: XeroClient, o: SeedOpts = {}): Promise<{ contacts: number; bills: number; paid: number; creditNotes: number; attachments: number; skippedCurrencies: string[] }> {
  const log = o.log ?? (() => {});
  const today = o.today ?? new Date();
  const dir = o.dir ?? dataDir();
  const tag = (k: string) => `${TAG}${k}`;

  const existingContacts = (await client.getAll<XC>('/Contacts', 'Contacts', { includeArchived: 'true' }, 100)).filter((c) => c.AccountNumber?.startsWith(TAG));
  const contactId = new Map<string, string>();
  let createdContacts = 0;
  for (const v of VENDORS) {
    const details = formatBankDetails(v.bank);
    // Xero's API can neither edit nor restore an archived contact, and it refuses a new contact with an archived one's name.
    // So an archived seed contact is skipped and the vendor is created again under its next account number and legal name.
    const at = (g: number) => existingContacts.find((c) => c.AccountNumber === genTag(tag(v.key), g));
    let gen = 0;
    let have = at(gen);
    while (have?.ContactStatus === 'ARCHIVED') have = at(++gen);
    if (have) {
      contactId.set(v.key, have.ContactID);
      if (have.BankAccountDetails !== details) {
        await client.request('POST', `/Contacts/${have.ContactID}`, { json: { Contacts: [{ ContactID: have.ContactID, BankAccountDetails: details }] } });
      }
      continue;
    }
    const name = genName(v.name, gen);
    const r = await client.request<{ Contacts: XC[] }>('POST', '/Contacts', {
      json: { Contacts: [{ Name: name, EmailAddress: v.email, AccountNumber: genTag(tag(v.key), gen), BankAccountDetails: details, Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: v.phone }] }] },
    });
    contactId.set(v.key, r.Contacts[0]!.ContactID);
    createdContacts++;
    log(`contact ${name}`);
  }

  const accounts = await client.get<{ Accounts?: { Code?: string }[] }>('/Accounts', { where: 'Class=="EXPENSE" AND Status=="ACTIVE"' });
  const expenseCode = accounts.Accounts?.find((a) => a.Code)?.Code;
  const bank = await client.get<{ Accounts?: { AccountID: string }[] }>('/Accounts', { where: 'Type=="BANK"' });
  const bankId = bank.Accounts?.[0]?.AccountID;
  if (!expenseCode || !bankId) throw new XeroError('The organisation needs an expense account and a bank account.', 'http');

  const existing = (await client.getAll<XI>('/Invoices', 'Invoices', { where: 'Type=="ACCPAY"' }, 100)).filter((i) => i.Reference?.startsWith(TAG) && i.Status !== 'VOIDED' && i.Status !== 'DELETED');
  const unsupported = new Set<string>();
  const skippedCurrencies: string[] = [];
  let bills = 0;
  let paid = 0;
  let attachments = 0;
  const vendorOf = (key: string) => VENDORS.find((v) => v.key === key)!;

  for (const b of BILLS.slice().sort((a, c) => (a.currency === 'GBP' ? 0 : 1) - (c.currency === 'GBP' ? 0 : 1))) {
    if (unsupported.has(b.currency)) continue;
    let inv = existing.find((i) => i.Reference === tag(b.key));
    const issued = day(today, b.billDaysAgo);
    if (!inv) {
      try {
        // PUT only creates; POST would match a voided bill with the same number and try to update it.
        const r = await client.request<{ Invoices: XI[] }>('PUT', '/Invoices', {
          json: {
            Invoices: [{
              Type: 'ACCPAY', Contact: { ContactID: contactId.get(b.vendor) }, InvoiceNumber: b.number, Reference: tag(b.key),
              Date: issued, DueDate: day(today, b.billDaysAgo - 30), CurrencyCode: b.currency, LineAmountTypes: 'NoTax', Status: 'AUTHORISED',
              LineItems: [{ Description: b.note, Quantity: 1, UnitAmount: b.amount, AccountCode: expenseCode }],
            }],
          },
        });
        inv = r.Invoices[0]!;
        bills++;
        log(`bill ${b.number} ${b.currency} ${b.amount}`);
      } catch (e) {
        if (e instanceof XeroError && e.code === 'http' && b.currency !== 'GBP') {
          unsupported.add(b.currency);
          skippedCurrencies.push(b.currency);
          log(`${b.currency} is not accepted by this organisation (${e.message}); skipping ${b.currency} bills`);
          continue;
        }
        throw e;
      }
    }
    if (b.paid && inv.Status === 'AUTHORISED') {
      await client.request('PUT', '/Payments', { json: { Invoice: { InvoiceID: inv.InvoiceID }, Account: { AccountID: bankId }, Amount: b.amount, Date: day(today, b.paid.daysAgo), Reference: tag(`PAY-${b.key}`) } });
      paid++;
    }
    if (b.attach && !inv.HasAttachments) {
      const f = await simpleInvoicePdf(b, vendorOf(b.vendor).name, issued);
      await client.request('PUT', `/Invoices/${inv.InvoiceID}/Attachments/${encodeURIComponent(f.name)}`, { body: f.data, contentType: f.type });
      attachments++;
    }
  }

  const haveCn = (await client.getAll<XCN>('/CreditNotes', 'CreditNotes', { where: 'Type=="ACCPAYCREDIT"' }, 100)).filter((c) => c.CreditNoteNumber?.startsWith(TAG) && c.Status !== 'VOIDED' && c.Status !== 'DELETED');
  let creditNotes = 0;
  for (const c of CREDIT_NOTES) {
    if (haveCn.some((x) => x.CreditNoteNumber === tag(c.number))) continue;
    await client.request('PUT', '/CreditNotes', {
      json: {
        CreditNotes: [{
          Type: 'ACCPAYCREDIT', Contact: { ContactID: contactId.get(c.vendor) }, CreditNoteNumber: tag(c.number), Reference: c.appliesTo,
          Date: day(today, c.daysAgo), CurrencyCode: c.currency, LineAmountTypes: 'NoTax', Status: 'AUTHORISED',
          LineItems: [{ Description: `Credit against ${c.appliesTo}`, Quantity: 1, UnitAmount: c.amount, AccountCode: expenseCode }],
        }],
      },
    });
    creditNotes++;
    log(`credit note ${c.number}`);
  }

  // What Paylock last verified per contact. The bank-change and mismatch vendors differ from Xero on purpose.
  const master = readMaster(dir);
  for (const v of VENDORS) {
    const id = contactId.get(v.key);
    if (id && v.master) master[id] = { bank: formatBankDetails(v.master.bank), verifiedOn: v.master.verifiedOn };
  }
  writeMaster(master, dir);

  const raw = bankChangeEmail(new Date(today.getTime() - 86_400_000), `pl-bank-change-${day(today, 1)}`);
  mkdirSync(path.join(dir, 'xero-inbox'), { recursive: true });
  writeFileSync(path.join(dir, 'xero-inbox', 'bank-change-tallis.eml'), raw);
  if (o.smtp !== false) {
    const sent = await sendEmail(raw, o.smtp ?? { host: process.env.PAYLOCK_SMTP_HOST ?? '127.0.0.1', port: Number(process.env.PAYLOCK_SMTP_PORT ?? 1025) });
    log(sent ? 'bank-change email sent to the forwarding inbox (Mailpit)' : 'Mailpit is not running; the bank-change email is in data/xero-inbox and the sync will pick it up');
  }
  return { contacts: createdContacts, bills, paid, creditNotes, attachments, skippedCurrencies };
}

export async function resetSeed(client: XeroClient, o: SeedOpts = {}): Promise<{ voided: number; creditNotes: number; contacts: number }> {
  const log = o.log ?? (() => {});
  const dir = o.dir ?? dataDir();
  const invoices = (await client.getAll<XI>('/Invoices', 'Invoices', { where: 'Type=="ACCPAY"' }, 100)).filter((i) => i.Reference?.startsWith(TAG) && (i.Status === 'AUTHORISED' || i.Status === 'PAID' || i.Status === 'DRAFT' || i.Status === 'SUBMITTED'));
  const ids = new Set(invoices.map((i) => i.InvoiceID));
  const payments = (await client.getAll<XP>('/Payments', 'Payments', { where: 'PaymentType=="ACCPAYPAYMENT"' }, 100)).filter((p) => p.Status === 'AUTHORISED' && p.Invoice?.InvoiceID && ids.has(p.Invoice.InvoiceID));
  for (const p of payments) await client.request('POST', `/Payments/${p.PaymentID}`, { json: { Status: 'DELETED' } });
  for (const i of invoices) {
    await client.request('POST', `/Invoices/${i.InvoiceID}`, { json: { InvoiceID: i.InvoiceID, Status: i.Status === 'DRAFT' || i.Status === 'SUBMITTED' ? 'DELETED' : 'VOIDED' } });
    log(`voided bill ${i.InvoiceNumber ?? i.InvoiceID}`);
  }
  const cns = (await client.getAll<XCN>('/CreditNotes', 'CreditNotes', { where: 'Type=="ACCPAYCREDIT"' }, 100)).filter((c) => c.CreditNoteNumber?.startsWith(TAG) && c.Status === 'AUTHORISED');
  for (const c of cns) {
    await client.request('POST', `/CreditNotes/${c.CreditNoteID}`, { json: { CreditNoteID: c.CreditNoteID, Status: 'VOIDED' } });
    log(`voided credit note ${c.CreditNoteNumber}`);
  }
  const contacts = (await client.getAll<XC>('/Contacts', 'Contacts', {}, 100)).filter((c) => c.AccountNumber?.startsWith(TAG));
  const master = readMaster(dir);
  // Contacts stay active: Xero's API cannot restore an archived contact, so archiving would block the next seed.
  for (const c of contacts) delete master[c.ContactID];
  writeMaster(master, dir);
  rmSync(path.join(dir, 'xero-inbox', 'bank-change-tallis.eml'), { force: true });
  return { voided: invoices.length, creditNotes: cns.length, contacts: contacts.length };
}
