// Mirrors apps/web/src/lib/types.ts. Keep the names identical.
export type Ccy = 'INR' | 'GBP' | 'EUR' | 'USD';
export interface Money { amount: number; currency: Ccy }

export interface Connection {
  kind: 'accounting' | 'mailbox' | 'rail' | 'notify';
  provider: string;
  status: 'connected' | 'not_connected' | 'error';
  detail?: string;
}
export type Role = 'owner' | 'approver' | 'clerk';
export const ROLES: Role[] = ['owner', 'approver', 'clerk'];
export interface CurrentUser { id: string; name: string; email: string; role: Role; workspace: string }
export interface Person { email: string; name: string; role: Role; status: 'active' | 'invited'; invitedBy?: string; lastSignIn?: string }
export interface Workspace { name: string; demo: boolean; homeCountry: string; countryPacks: string[]; connections: Connection[] }

export type RunStatus = 'running' | 'awaiting_approval' | 'approved' | 'rejected' | 'finalised_by_watchdog' | 'failed';
export type RunTrigger = 'upload' | 'schedule' | 'connector' | 'manual';
export interface RunSummary {
  id: string; name: string; status: RunStatus; trigger: RunTrigger; startedAt: string; finishedAt?: string;
  payments: number; counts: { release: number; adjust: number; hold: number };
  totals: Money[]; held: Money[]; model: string; costUsd?: number; durationMs?: number; source: string;
}

export interface Payout {
  rowId: number; vendorId: string; vendorName: string; rail: string; reference: string; amount: Money;
  status: 'queued' | 'sent' | 'paid' | 'failed' | 'reversed'; providerId?: string; reason?: string; updatedAt: string;
}

export interface AuditEntry { at: string; actor: string; action: string; runId?: string; detail: string; hash?: string }

export type VendorFlagCode = 'BANK_CHANGE_REQUESTED' | 'BANK_UNVERIFIED' | 'SHARED_ACCOUNT' | 'NEW_VENDOR' | 'LOOKALIKE_SENDER';
export interface VendorFlag { code: VendorFlagCode; since: string; source: string; detail: string }
export interface Vendor {
  id: string; name: string; country?: string; currency?: Ccy; email?: string; bankMasked?: string;
  bankVerifiedOn?: string; createdOn?: string; flags: VendorFlag[]; lastPaid?: string;
}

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
