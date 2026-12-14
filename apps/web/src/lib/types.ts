import type { RunResult, PaymentRow, Vendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef } from '../../../../packages/core/src/types';

import type { RunEvent } from '../../../../packages/agent/src/turnRunner';
import type { InputProblem } from '../../../../packages/core/src/types';

export type { RunEvent, InputProblem };
export type { RunResult, PaymentRow, Vendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef };

export interface CaseEntry {
  id: string;
  path: string;
  kind: string;
}

/** Body of GET /cases/inspect. */
export interface CaseInspection {
  dir: string;
  counts: { payments: number; vendors: number; ledger: number; inbox: number; documents: number };
  mappingNotes: string[];
  inputProblems: InputProblem[];
  documents: string[];
  payments: { rowId: number; vendorId: string; invoiceRefs: string[]; amount: Minor; currency: Currency; mode: string }[];
  vendors: { vendorId: string; name: string; status: string }[];
}

export interface StartedRun {
  runId: string;
  sessionId?: string;
  sessionUrl?: string;
  model?: string;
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
  /** provisional: code checks only, shown before the agent has finished. final: decisions.json exists. */
  stage?: 'provisional' | 'final';
  finalisedBy?: 'agent' | 'watchdog';
  result: RunResult;
  overrides: GateVerdict['overrides'];
  rejectedFindings: GateVerdict['rejectedFindings'];
  payouts: Payout[];
  outbox: OutboxItem[];
  payments?: PaymentRow[];
  vendors?: Pick<Vendor, 'vendorId' | 'name'>[];
}

export interface Api {
  listCases(): Promise<CaseEntry[]>;
  inspectCase(dir: string): Promise<CaseInspection>;
  listModels(): Promise<ModelList>;
  startRun(caseDir: string, model?: string): Promise<StartedRun>;
  openEvents(runId: string, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void>;
  approve(runId: string, toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<void>;
  getResult(runId: string): Promise<ResultPayload | null>;
  fileUrl(runId: string, name: 'bank_upload.csv' | 'audit.json'): string;
}

export interface ModelList {
  default: string;
  models: { name: string; id: string }[];
}
