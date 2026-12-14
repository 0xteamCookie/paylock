import type { CaseEntry, CaseInspection } from '../lib/types';
import { payments, vendors } from './result';

export const casesFixture: CaseEntry[] = [
  { id: 'week-50', path: 'samples/week-50', kind: 'sample' },
  { id: 'clean-week', path: 'samples/clean-week', kind: 'sample' },
  { id: 'hard-01', path: 'cases/hard-01', kind: 'hard' },
];

export const inspectionFixture: CaseInspection = {
  dir: 'samples/week-50',
  counts: { payments: 12, vendors: 12, ledger: 61, inbox: 4, documents: 12 },
  mappingNotes: ['payment_run.csv: "Vch No" mapped to invoice reference', 'vendors.csv: "A/c No" mapped to account'],
  inputProblems: [],
  documents: [
    'acme-0412.pdf', 'brightline-bl-8841.pdf', 'sunrise-sp-2201.pdf', 'northwind-nw-5530.pdf', 'delta-dt-1907.pdf', 'everest-est-318.jpg',
    'globex-gs-7710.pdf', 'harbor-hff-092.pdf', 'indus-ic-6120.pdf', 'jaya-jc-0455.pdf', 'kaveri-koi-77.pdf', 'lumen-lm-0031.pdf',
  ].map((n) => `invoices/${n}`),
  payments: payments.map((p) => ({ rowId: p.rowId, vendorId: p.vendorId, invoiceRefs: p.invoiceRefs, amount: p.amount, currency: p.currency, mode: p.mode })),
  vendors: vendors.map((v) => ({ vendorId: v.vendorId, name: v.name, status: 'active' })),
};
