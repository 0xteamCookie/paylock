import type { RunResult, PaymentRow, Vendor as CoreVendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef, DecisionKind, ReasonCode } from '../../../../packages/core/src/types';

import type { RunEvent } from '../../../../packages/agent/src/turnRunner';
import type { InputProblem } from '../../../../packages/core/src/types';

export type { RunEvent, InputProblem };
export type { RunResult, PaymentRow, CoreVendor, GateVerdict, Minor, Currency, CheckHit, PaymentDecision, SourceRef, DecisionKind, ReasonCode };

/* ---------- Workspace API v2 (CONTRACT.md). Names mirror packages/agent/src/workspace/types.ts. ---------- */

export type Ccy = 'INR' | 'GBP' | 'EUR' | 'USD';
export interface Money { amount: number; currency: Ccy }

export type Role = 'owner' | 'approver' | 'clerk';
export interface CurrentUser { id: string; name: string; email: string; role: Role; workspace: string }
export interface Person { email: string; name: string; role: Role; status: 'active' | 'invited'; invitedBy?: string }
export interface Signer { name: string; email: string }
/** One row of GET /approvals. */
export interface ApprovalItem {
  runId: string; runName: string; toolCallId: string; tool: string; summary: string; totals: Money[]; held: Money[]; hash?: string;
  requestedAt: string; status: 'pending' | 'done'; outcome?: 'approved' | 'denied' | 'expired'; decidedAt?: string; decidedBy?: string;
  dualApproval: boolean; firstSigner?: Signer; needsSecond: boolean;
}
export interface ApprovalPage { items: ApprovalItem[]; nextCursor: string | null; total?: number }
export interface ApproveReply { awaitingSecond?: boolean; firstSigner?: Signer }

export interface Workspace {
  name: string; demo: boolean; homeCountry: string; countryPacks: string[];
  connections: Connection[];
}
export interface Connection {
  kind: 'accounting' | 'mailbox' | 'rail' | 'notify';
  provider: string; // xero|qbo|files|forward|airwallex|increase|wise|mock|email|slack
  status: 'connected' | 'not_connected' | 'error';
  detail?: string;
}

export type RunStatus = 'running' | 'awaiting_approval' | 'approved' | 'rejected' | 'finalised_by_watchdog' | 'failed';
export interface RunSummary {
  id: string; name: string; status: RunStatus;
  trigger: 'upload' | 'schedule' | 'connector' | 'manual'; startedAt: string; finishedAt?: string;
  payments: number; counts: { release: number; adjust: number; hold: number };
  totals: Money[]; held: Money[]; model: string; costUsd?: number; durationMs?: number; source: string;
}

export interface Payout {
  rowId: number; vendorId: string; vendorName: string; rail: string; reference: string;
  amount: Money; status: 'queued' | 'sent' | 'paid' | 'failed' | 'reversed'; providerId?: string; reason?: string; updatedAt: string;
}
export type WorkspacePayout = Payout & { runId: string };

export interface AuditEntry { at: string; actor: string; action: string; runId?: string; detail: string; hash?: string }

export interface Vendor {
  id: string; name: string; country?: string; currency?: Ccy; email?: string; bankMasked?: string;
  bankVerifiedOn?: string; createdOn?: string; flags: VendorFlag[]; lastPaid?: string;
}
export interface VendorFlag {
  code: 'BANK_CHANGE_REQUESTED' | 'BANK_UNVERIFIED' | 'SHARED_ACCOUNT' | 'NEW_VENDOR' | 'LOOKALIKE_SENDER';
  since: string; source: string; detail: string;
}

/** A paged list response from the API. */
export interface Page<T> { items: T[]; nextCursor: string | null; total?: number }

export interface InboxItem {
  id: string; receivedAt: string; from: string; replyTo?: string; subject: string; vendorId?: string;
  signals: string[]; action: 'none' | 'vendor_flagged'; excerpt: string;
}

export interface Notice {
  id: string; at: string; kind: 'run_ready' | 'vendor_flagged' | 'payout_failed' | 'watchdog';
  title: string; body: string; runId?: string; vendorId?: string; read: boolean; channels: string[];
}

export interface Settings {
  workspaceName: string; demo: boolean; defaultModel: string; railsByCurrency: Record<Ccy, string>; countryPacks: string[]; homeCountry: string;
  dualApprovalLimit: Record<Ccy, number>; newVendorLimit: Record<Ccy, number>; watchdogSeconds: number;
  notify: { email: string[]; slack: boolean; inApp: true }; schedule?: { cron: string; source: string };
}

/* ---------- Existing agent API ---------- */

export interface CaseEntry { id: string; path: string; kind: string }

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

export interface StartedRun { runId: string; sessionId?: string; sessionUrl?: string; model?: string }

/** A payout row inside GET /runs/:id/result (the bank adapter's view). */
export interface ResultPayout {
  rowId: number; vendorId: string; amount: Minor; currency: Currency;
  status: 'processed' | 'pending' | 'failed' | 'reversed';
  reference?: string; account?: string; ifsc?: string; at?: string; note?: string;
}

export interface OutboxItem { id: string; kind: string; to: string; subject: string; body: string; sentAt?: string; vendorId?: string; rowId?: number }

/** Body of GET /runs/:id/result. */
export interface ResultPayload {
  /** provisional: code checks only, shown before the agent has finished. final: decisions.json exists. */
  stage?: 'provisional' | 'final';
  finalisedBy?: 'agent' | 'watchdog';
  result: RunResult;
  overrides: GateVerdict['overrides'];
  rejectedFindings: GateVerdict['rejectedFindings'];
  payouts: ResultPayout[];
  outbox: OutboxItem[];
  payments?: PaymentRow[];
  vendors?: Pick<CoreVendor, 'vendorId' | 'name'>[];
}

export interface ModelList { default: string; models: { name: string; id: string }[] }

export type RunTrigger = RunSummary['trigger'];
export interface StartOptions { caseDir: string; model?: string; name?: string; trigger?: RunTrigger }

/** GET /connect/xero/status. */
export interface XeroStatus { connected: boolean; org?: string; tenantId?: string; lastSync?: string }
/** POST /connect/xero/sync. */
export interface XeroSync { caseDir: string; bills: number; vendors: number }

export interface Api {
  listCases(): Promise<CaseEntry[]>;
  inspectCase(dir: string): Promise<CaseInspection>;
  listModels(): Promise<ModelList>;
  startRun(opts: StartOptions): Promise<StartedRun>;
  openEvents(runId: string, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void>;
  approve(runId: string, toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<ApproveReply>;
  /** `query` is the string cursorQuery builds, plus filters: status, tool. */
  listApprovals(query: string, signal?: AbortSignal): Promise<ApprovalPage>;
  getResult(runId: string): Promise<ResultPayload | null>;
  fileUrl(runId: string, name: 'bank_upload.csv' | 'audit.json'): string;

  me(): Promise<CurrentUser>;
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  listPeople(): Promise<Person[]>;
  invitePerson(email: string, role: Role): Promise<Person>;
  setPersonRole(email: string, role: Role): Promise<Person>;
  removePerson(email: string): Promise<void>;
  getWorkspace(): Promise<Workspace>;
  listRuns(status?: RunStatus): Promise<RunSummary[]>;
  runPayouts(runId: string): Promise<Payout[]>;
  listPayouts(): Promise<WorkspacePayout[]>;
  listAudit(q?: { runId?: string; actor?: string }): Promise<AuditEntry[]>;
  listVendors(): Promise<Vendor[]>;
  listInbox(): Promise<InboxItem[]>;
  listNotifications(): Promise<Notice[]>;
  readNotification(id: string): Promise<void>;
  getSettings(): Promise<Settings>;
  putSettings(patch: Partial<Settings>): Promise<Settings>;

  /** null when the server has no Xero connector. */
  xeroStatus(): Promise<XeroStatus | null>;
  xeroSync(): Promise<XeroSync>;
  xeroDisconnect(): Promise<void>;
  /** Where the browser goes to connect an accounting system. */
  connectUrl(provider: string): string;
}
