// In-memory model of a generated case. The oracle reads the O* parts (truth); the renderers read the rest.
import type { ODoc, OEmail, OLedger, OPayment, OPolicy, OVendor } from '../oracle.js';
import type { Sector } from './pools.js';
import type { Rng } from './rng.js';

export type NumStyle = 's1' | 's2' | 's3' | 's4';

export interface GVendor extends OVendor {
  sector: Sector;
  address: string;
  stateCode: string;
  bankName: string;
  contact: string;
  numStyle: NumStyle;
  code: string;
  seq: number;
  foreign: boolean;
}

export interface InvLine {
  desc: string;
  code: string;
  qty: number;
  rate: number; // minor, display only
  amount: number; // minor
}

export interface InvMeta {
  ratePct: number;
  lines: InvLine[];
}

export interface GDoc extends ODoc {
  kind: 'pdf' | 'scan';
  heavy: boolean; // heavy noise, meant to be unreadable
  title: string;
  sellerName: string;
  sellerAddress: string;
  sellerPan?: string;
  buyerName: string;
  buyerAddress: string;
  lines: InvLine[];
  ratePct: number;
  bankName?: string;
  placeStateName: string;
  seed: number;
}

export interface GEmail extends OEmail {
  fromName: string;
  fromAddr: string;
  replyTo?: string;
  to: string;
  subject: string;
  body: string;
  hour: number;
  minute: number;
  authPass: boolean;
  letter?: { fileName: string; vendorName: string; vendorAddress: string; account: string; ifsc: string; bankName: string; gstin?: string; phone: string };
}

export interface GStatement {
  vendorId: string;
  file: string;
  extraInvoice?: { docNo: string; date: string; amount: number }; // supplier shows it, our books do not
}

export type AmountStyle = 'plain' | 'indian' | 'intl';

export interface GWorld {
  caseId: string;
  seed: number;
  kinds: string[];
  heldOut: boolean;
  description: string;
  policy: OPolicy;
  ourName: string;
  ourAddress: string;
  ourState: string;
  ourDomain: string;
  vendors: GVendor[];
  ledger: OLedger[];
  payments: OPayment[];
  docs: GDoc[];
  emails: GEmail[];
  statements: GStatement[];
  invMeta: Map<string, InvMeta>; // vendorId|docNo
  usedTotals: Set<number>;
  touched: Set<string>; // vendors already used by a hard kind
  badTotal?: boolean;
  style: AmountStyle;
  controlTotal?: { amount: number; count: number };
  withTotalRow: boolean;
  inputUnclear?: boolean;
  garble?: 'rename' | 'missing';
  rng: Rng;
}
