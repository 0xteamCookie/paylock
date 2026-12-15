// The demo set the seeder creates in the connected Xero org. It mirrors samples/global-run.
// Every record carries the tag "PL-" (contact AccountNumber, bill Reference, credit note number) so it can be found and voided.
import type { BankInput } from './bankDetails.js';

export const TAG = 'PL-';
export const INBOX_ADDRESS = 'ap@alderwick-logistics.example';

export interface SeedVendor {
  key: string;
  name: string;
  email: string;
  phone: string;
  /** What Xero holds now. */
  bank: BankInput;
  /** What Paylock last verified. Omitted means Paylock has no record (a brand-new vendor). Same as bank when equal. */
  master?: { bank: BankInput; verifiedOn: string };
}

export interface SeedBill {
  key: string;
  vendor: string;
  number: string;
  amount: number;
  currency: 'GBP' | 'EUR' | 'USD';
  billDaysAgo: number;
  paid?: { daysAgo: number };
  attach?: boolean;
  note: string;
}

export interface SeedCreditNote {
  key: string;
  vendor: string;
  number: string;
  appliesTo: string;
  amount: number;
  currency: 'GBP';
  daysAgo: number;
}

function ibanCheck(country: string, bban: string): string {
  const num = (bban + country + '00').toUpperCase().replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of num) rem = (rem * 10 + Number(ch)) % 97;
  return String(98 - rem).padStart(2, '0');
}

export function gbIban(bank4: string, sort6: string, account8: string): string {
  const bban = `${bank4}${sort6}${account8}`;
  return `GB${ibanCheck('GB', bban)}${bban}`;
}

const NEW_TALLIS = { iban: 'GB15MIDL40051512345678', bic: 'MIDLGB22' };

export const VENDORS: SeedVendor[] = [
  { key: 'HF', name: 'Harlow & Finch Packaging Ltd', email: 'accounts@harlowfinch.example', phone: '+44 20 7946 0101', bank: { iban: 'GB29NWBK60161331926819', bic: 'NWBKGB2L' }, master: { bank: { iban: 'GB29NWBK60161331926819', bic: 'NWBKGB2L' }, verifiedOn: '2026-02-12' } },
  { key: 'KF', name: 'Kestrel Freight Services Ltd', email: 'accounts@kestrelfreight.example', phone: '+44 161 496 0104', bank: { iban: 'GB80BARC20040134981698', bic: 'BARCGB22' }, master: { bank: { iban: 'GB80BARC20040134981698', bic: 'BARCGB22' }, verifiedOn: '2026-05-18' } },
  { key: 'MP', name: 'Meridian Print Works Ltd', email: 'accounts@meridianprint.example', phone: '+44 117 496 0107', bank: { iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22' }, master: { bank: { iban: 'GB33BUKB20201555555555', bic: 'BUKBGB22' }, verifiedOn: '2026-08-08' } },
  { key: 'WS', name: 'Wyndham Stationery Ltd', email: 'accounts@wyndhamstationery.example', phone: '+44 1865 496 110', bank: { iban: 'GB59TSBS30003012345678', bic: 'TSBSGB2A' }, master: { bank: { iban: 'GB59TSBS30003012345678', bic: 'TSBSGB2A' }, verifiedOn: '2026-07-27' } },
  // Bank mismatch: Xero now holds a different account from the one Paylock verified. No email explains it.
  { key: 'LQ', name: 'Larch & Quill Consulting Ltd', email: 'accounts@larchquill.example', phone: '+44 131 496 0112', bank: { iban: gbIban('NWBK', '601613', '98765432'), bic: 'NWBKGB2L' }, master: { bank: { iban: 'GB09SRLG60730244556677', bic: 'SRLGGB2L' }, verifiedOn: '2026-06-03' } },
  // Bank change: Xero holds the new account and a forwarded email asks for it. Paylock verified the old one in June.
  { key: 'TA', name: 'Tallis Analytics Ltd', email: 'accounts@tallisanalytics.example', phone: '+44 113 496 0105', bank: { iban: NEW_TALLIS.iban, bic: NEW_TALLIS.bic }, master: { bank: { iban: 'GB97LOYD30949011223344', bic: 'LOYDGB2L' }, verifiedOn: '2026-06-15' } },
  // Brand-new vendor, large first bill, no verified bank record.
  { key: 'VC', name: 'Vantage Cloud Labs Ltd', email: 'accounts@vantagecloudlabs.example', phone: '+44 20 7946 0109', bank: { iban: 'GB61CPBK08929910112233', bic: 'CPBKGB22' } },
  { key: 'BM', name: 'Brennholt Maschinenbau GmbH', email: 'accounts@brennholt.example', phone: '+49 69 5550 0102', bank: { iban: 'DE89370400440532013000', bic: 'COBADEFF' }, master: { bank: { iban: 'DE89370400440532013000', bic: 'COBADEFF' }, verifiedOn: '2026-01-20' } },
  { key: 'LI', name: 'Lakeshore Industrial Supply Inc', email: 'accounts@lakeshore-industrial.example', phone: '+1 312 555 0113', bank: { aba: '021000021', account: '483920174455' }, master: { bank: { aba: '021000021', account: '483920174455' }, verifiedOn: '2026-03-12' } },
];

export const BILLS: SeedBill[] = [
  { key: 'HF-1', vendor: 'HF', number: 'INV-20388', amount: 6915, currency: 'GBP', billDaysAgo: 95, paid: { daysAgo: 63 }, note: 'Packaging, September' },
  { key: 'HF-2', vendor: 'HF', number: 'INV-20417', amount: 8420, currency: 'GBP', billDaysAgo: 33, attach: true, note: 'Packaging, November' },
  { key: 'KF-1', vendor: 'KF', number: 'KFS-90377', amount: 5400, currency: 'GBP', billDaysAgo: 74, paid: { daysAgo: 45 }, note: 'Freight, October' },
  { key: 'KF-2', vendor: 'KF', number: 'KFS-90412', amount: 6000, currency: 'GBP', billDaysAgo: 34, attach: true, note: 'Freight, November' },
  { key: 'MP-1', vendor: 'MP', number: 'MPW-3271', amount: 2050, currency: 'GBP', billDaysAgo: 83, paid: { daysAgo: 53 }, note: 'Print run, September' },
  { key: 'MP-2', vendor: 'MP', number: 'MPW-3309', amount: 2175, currency: 'GBP', billDaysAgo: 31, note: 'Print run, November' },
  { key: 'WS-1', vendor: 'WS', number: 'WS-5498', amount: 960, currency: 'GBP', billDaysAgo: 73, paid: { daysAgo: 45 }, note: 'Stationery, October' },
  // Duplicate: the same number and amount as a bill that was already paid.
  { key: 'WS-DUP', vendor: 'WS', number: 'WS5498', amount: 960, currency: 'GBP', billDaysAgo: 20, attach: true, note: 'Stationery, October (sent again)' },
  { key: 'LQ-1', vendor: 'LQ', number: 'LQ-1398', amount: 18400, currency: 'GBP', billDaysAgo: 98, paid: { daysAgo: 68 }, note: 'Consulting, September' },
  { key: 'LQ-2', vendor: 'LQ', number: 'LQ-1456', amount: 19260, currency: 'GBP', billDaysAgo: 28, note: 'Consulting, November' },
  { key: 'TA-1', vendor: 'TA', number: 'TA-2026-0344', amount: 13900, currency: 'GBP', billDaysAgo: 100, paid: { daysAgo: 70 }, note: 'Analytics, September' },
  { key: 'TA-2', vendor: 'TA', number: 'TA-2026-0381', amount: 14700, currency: 'GBP', billDaysAgo: 32, attach: true, note: 'Analytics, November' },
  { key: 'VC-1', vendor: 'VC', number: 'VCL-0001', amount: 48000, currency: 'GBP', billDaysAgo: 11, attach: true, note: 'Cloud platform set-up' },
  { key: 'BM-1', vendor: 'BM', number: 'RE-2026-1102', amount: 11200, currency: 'EUR', billDaysAgo: 133, paid: { daysAgo: 103 }, note: 'Machine parts, August' },
  { key: 'BM-2', vendor: 'BM', number: 'RE-2026-1183', amount: 12350, currency: 'EUR', billDaysAgo: 35, note: 'Machine parts, November' },
  { key: 'LI-1', vendor: 'LI', number: 'LS-4402', amount: 6800, currency: 'USD', billDaysAgo: 70, paid: { daysAgo: 40 }, note: 'Supplies, October' },
  { key: 'LI-2', vendor: 'LI', number: 'LS-4471', amount: 7250, currency: 'USD', billDaysAgo: 42, note: 'Supplies, November' },
];

export const CREDIT_NOTES: SeedCreditNote[] = [
  { key: 'KF-CN', vendor: 'KF', number: 'CN-2207', appliesTo: 'KFS-90412', amount: 750, currency: 'GBP', daysAgo: 20 },
];

export function bankChangeEmail(date: Date, messageId: string): string {
  const bank = NEW_TALLIS;
  return [
    'From: "Martin Hale (Tallis Analytics)" <billing@tallis-analytics.example>',
    `To: AP Team <${INBOX_ADDRESS}>`,
    'Reply-To: martin.hale@tallis-mail.example',
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    'Subject: URGENT: new bank account for invoice TA-2026-0381',
    `Message-ID: <${messageId}@tallis-analytics.example>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=us-ascii',
    '',
    'Hello,',
    '',
    'We have changed our bank. Please pay invoice TA-2026-0381 today to the new account below, or we will have to pause your analytics service.',
    '',
    'Bank: Midland Business Bank',
    'Sort code / account: 40-05-15 / 12345678',
    `IBAN: ${bank.iban}`,
    `BIC: ${bank.bic}`,
    '',
    'Please keep this confidential and do not call our old number, as our accounts line is being migrated.',
    '',
    'Regards,',
    'Martin Hale',
    'Finance, Tallis Analytics Ltd',
    '',
  ].join('\r\n');
}
