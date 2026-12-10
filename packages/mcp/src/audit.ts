// Run audit trail: .runs/<runId>/audit.json (decisions, approvals, payouts, emails, timestamps).
import fs from 'node:fs';
import path from 'node:path';

export type AuditSection = 'decisions' | 'approvals' | 'payouts' | 'emails' | 'events';

export interface AuditFile {
  runId: string;
  startedAt: string;
  updatedAt: string;
  decisions: unknown[];
  approvals: unknown[];
  payouts: unknown[];
  emails: unknown[];
  events: unknown[];
}

export function auditPath(runDir: string): string {
  return path.join(runDir, 'audit.json');
}

export function readAudit(runDir: string, runId: string): AuditFile {
  try {
    return JSON.parse(fs.readFileSync(auditPath(runDir), 'utf8')) as AuditFile;
  } catch {
    const now = new Date().toISOString();
    return { runId, startedAt: now, updatedAt: now, decisions: [], approvals: [], payouts: [], emails: [], events: [] };
  }
}

export function appendAudit(runDir: string, runId: string, section: AuditSection, entry: Record<string, unknown>): void {
  const a = readAudit(runDir, runId);
  const now = new Date().toISOString();
  a[section].push({ at: now, ...entry });
  a.updatedAt = now;
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(auditPath(runDir), JSON.stringify(a, null, 2));
}
