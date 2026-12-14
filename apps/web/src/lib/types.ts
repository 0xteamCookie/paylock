import type { RunResult, PaymentRow, Vendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef } from '../../../../packages/core/src/types';

export type { RunResult, PaymentRow, Vendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef };

export interface CaseEntry {
  id: string;
  path: string;
  kind: string;
}

export interface InventoryFile {
  path: string;
  size: number;
  kind: 'payments' | 'vendors' | 'ledger' | 'policy' | 'inbox' | 'invoice' | 'statement' | 'other';
  rows?: number;
}

export interface StartedRun {
  runId: string;
  sessionId: string;
  sessionUrl: string;
}

export interface Payout {
  rowId: number;
  vendorId: string;
  amount: Minor;
  currency: Currency;
  status: 'processed' | 'pending' | 'failed' | 'reversed';
  reference?: string;
  account?: string;
  ifsc?: string;
  at?: string;
  note?: string;
}

export interface OutboxItem {
  id: string;
  kind: string;
  to: string;
  subject: string;
  body: string;
  sentAt?: string;
  vendorId?: string;
  rowId?: number;
}

/** Body of GET /runs/:id/result. `payments` and `vendors` are optional additions (see report). */
export interface ResultPayload {
  result: RunResult;
  overrides: GateVerdict['overrides'];
  rejectedFindings: GateVerdict['rejectedFindings'];
  payouts: Payout[];
  outbox: OutboxItem[];
  payments?: PaymentRow[];
  vendors?: Pick<Vendor, 'vendorId' | 'name'>[];
}

/** Raw TrueForge session event after the relay. Only `type` is relied on. */
export interface SessionEvent {
  type: string;
  [k: string]: unknown;
}

export interface Api {
  listCases(): Promise<CaseEntry[]>;
  inspectCase(dir: string): Promise<InventoryFile[]>;
  startRun(caseDir: string): Promise<StartedRun>;
  openEvents(runId: string, onEvent: (e: SessionEvent) => void, signal: AbortSignal): Promise<void>;
  approve(runId: string, toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<void>;
  getResult(runId: string): Promise<ResultPayload | null>;
  fileUrl(runId: string, name: 'bank_upload.csv' | 'audit.json'): string;
}
