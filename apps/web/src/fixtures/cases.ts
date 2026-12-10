import type { CaseEntry, InventoryFile } from '../lib/types';

export const casesFixture: CaseEntry[] = [
  { id: 'week-50', path: 'samples/week-50', kind: 'sample' },
  { id: 'clean-week', path: 'samples/clean-week', kind: 'sample' },
  { id: 'hard-01', path: 'cases/hard-01', kind: 'hard' },
];

const f = (path: string, size: number, kind: InventoryFile['kind'], rows?: number): InventoryFile =>
  rows === undefined ? { path, size, kind } : { path, size, kind, rows };

export const inventoryFixture: InventoryFile[] = [
  f('payment_run.csv', 1840, 'payments', 12),
  f('vendors.csv', 3120, 'vendors', 12),
  f('ledger.csv', 9210, 'ledger', 61),
  f('policy.yaml', 410, 'policy'),
  f('inbox/northwind-urgent.eml', 2290, 'inbox'),
  f('inbox/indus-dispute.eml', 1780, 'inbox'),
  f('inbox/sunrise-credit-note.eml', 2410, 'inbox'),
  f('inbox/globex-remittance.eml', 1320, 'inbox'),
  ...[
    'acme-0412.pdf', 'brightline-bl-8841.pdf', 'sunrise-sp-2201.pdf', 'northwind-nw-5530.pdf', 'delta-dt-1907.pdf', 'everest-est-318.jpg',
    'globex-gs-7710.pdf', 'harbor-hff-092.pdf', 'indus-ic-6120.pdf', 'jaya-jc-0455.pdf', 'kaveri-koi-77.pdf', 'lumen-lm-0031.pdf',
  ].map((n) => f(`invoices/${n}`, n.endsWith('.jpg') ? 2_400_000 : 85_000, 'invoice')),
];
