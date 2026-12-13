// Per-run state in SQLite (node:sqlite) under .runs/<runId>/state.sqlite.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AgentFinding, CaseInput, InvoiceExtraction, StatementReconciliation } from '../../core/src/types.js';
import { ToolFail } from './util.js';
import { workspaceRunsDir } from './workspaceData.js';

/** Marker file the agent writes in a run folder when approvals are answered automatically (eval only). */
export const EVAL_MARKER = 'eval_auto_approve';

export const RUN_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

export function runsRoot(): string {
  return process.env.PAYLOCK_RUNS_DIR ?? path.join(process.cwd(), '.runs');
}

/** The root a run lives in: the workspace runs dir when the API created the run there, else the CLI and eval root. */
export function runsRootFor(runId: string): string {
  const ws = workspaceRunsDir();
  return RUN_ID_RE.test(runId) && fs.existsSync(path.join(ws, runId)) ? ws : runsRoot();
}

export function newRunId(): string {
  return `r${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
}

export interface PayoutRecord {
  runId: string;
  rowId: number;
  vendorId: string;
  amount: number;
  currency: string;
  payoutId: string;
  status: string;
  provider: string;
  detail?: string;
  at: string;
}

export interface BankChange {
  vendorId: string;
  prevAccount: string;
  prevIfscOrIban: string;
  account: string;
  ifscOrIban: string;
  callbackEvidence: string;
  at: string;
}

export class Store {
  readonly db: DatabaseSync;
  readonly runDir: string;

  constructor(public readonly runId: string, root = runsRoot()) {
    if (!RUN_ID_RE.test(runId)) throw new ToolFail(`Bad run id "${runId}".`, 'Run ids come from load_case.');
    this.runDir = path.join(root, runId);
    fs.mkdirSync(this.runDir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.runDir, 'state.sqlite'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS extractions (file TEXT PRIMARY KEY, json TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS holds (rowId INTEGER PRIMARY KEY, reason TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS denials (hash TEXT PRIMARY KEY, tool TEXT NOT NULL, args TEXT NOT NULL, reason TEXT, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS idem (key TEXT PRIMARY KEY, result TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS payouts (rowId INTEGER PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bank_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recons (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    `);
  }

  static exists(runId: string, root = runsRoot()): boolean {
    return RUN_ID_RE.test(runId) && fs.existsSync(path.join(root, runId, 'state.sqlite'));
  }

  private getMeta(k: string): string | undefined {
    const r = this.db.prepare('SELECT v FROM meta WHERE k=?').get(k) as { v: string } | undefined;
    return r?.v;
  }
  private setMeta(k: string, v: string): void {
    this.db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v);
  }

  isEvalAutoApproved(): boolean { return fs.existsSync(path.join(this.runDir, EVAL_MARKER)); }

  hasCase(): boolean { return this.getMeta('case') !== undefined; }

  setCase(c: CaseInput): void { this.setMeta('case', JSON.stringify(c)); }
  getCase(): CaseInput {
    const v = this.getMeta('case');
    if (!v) throw new ToolFail('This run has no case loaded.', 'Call load_case first.');
    return JSON.parse(v) as CaseInput;
  }

  saveExtraction(ex: InvoiceExtraction): void {
    this.db.prepare('INSERT INTO extractions(file,json,at) VALUES(?,?,?) ON CONFLICT(file) DO UPDATE SET json=excluded.json, at=excluded.at')
      .run(ex.file, JSON.stringify(ex), new Date().toISOString());
  }
  getExtractions(): InvoiceExtraction[] {
    return (this.db.prepare('SELECT json FROM extractions ORDER BY file').all() as { json: string }[]).map((r) => JSON.parse(r.json) as InvoiceExtraction);
  }

  setAcceptedFindings(f: AgentFinding[]): void { this.setMeta('findings', JSON.stringify(f)); }
  getAcceptedFindings(): AgentFinding[] {
    const v = this.getMeta('findings');
    return v ? (JSON.parse(v) as AgentFinding[]) : [];
  }

  addHold(rowId: number, reason: string): void {
    this.db.prepare('INSERT INTO holds(rowId,reason,at) VALUES(?,?,?) ON CONFLICT(rowId) DO UPDATE SET reason=excluded.reason, at=excluded.at')
      .run(rowId, reason, new Date().toISOString());
  }
  getHolds(): Map<number, string> {
    const m = new Map<number, string>();
    for (const r of this.db.prepare('SELECT rowId, reason FROM holds').all() as { rowId: number; reason: string }[]) m.set(r.rowId, r.reason);
    return m;
  }

  addDenial(hash: string, tool: string, args: unknown, reason?: string): void {
    this.db.prepare('INSERT OR REPLACE INTO denials(hash,tool,args,reason,at) VALUES(?,?,?,?,?)')
      .run(hash, tool, JSON.stringify(args), reason ?? null, new Date().toISOString());
  }
  getDenial(hash: string): { reason: string | null; at: string } | undefined {
    return this.db.prepare('SELECT reason, at FROM denials WHERE hash=?').get(hash) as { reason: string | null; at: string } | undefined;
  }

  getIdem(key: string): unknown | undefined {
    const r = this.db.prepare('SELECT result FROM idem WHERE key=?').get(key) as { result: string } | undefined;
    return r ? JSON.parse(r.result) : undefined;
  }
  setIdem(key: string, result: unknown): void {
    this.db.prepare('INSERT OR REPLACE INTO idem(key,result,at) VALUES(?,?,?)').run(key, JSON.stringify(result), new Date().toISOString());
  }

  addPayout(p: PayoutRecord): void {
    this.db.prepare('INSERT OR REPLACE INTO payouts(rowId,json) VALUES(?,?)').run(p.rowId, JSON.stringify(p));
  }
  getPayout(rowId: number): PayoutRecord | undefined {
    const r = this.db.prepare('SELECT json FROM payouts WHERE rowId=?').get(rowId) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as PayoutRecord) : undefined;
  }
  allPayouts(): PayoutRecord[] {
    return (this.db.prepare('SELECT json FROM payouts ORDER BY rowId').all() as { json: string }[]).map((r) => JSON.parse(r.json) as PayoutRecord);
  }

  addBankChange(c: BankChange): void {
    this.db.prepare('INSERT INTO bank_changes(json) VALUES(?)').run(JSON.stringify(c));
  }
  getBankChanges(): BankChange[] {
    return (this.db.prepare('SELECT json FROM bank_changes ORDER BY id').all() as { json: string }[]).map((r) => JSON.parse(r.json) as BankChange);
  }

  saveRecon(r: StatementReconciliation): void {
    this.db.prepare('INSERT OR REPLACE INTO recons(key,json) VALUES(?,?)').run(`${r.vendorId}|${r.statementFile}`, JSON.stringify(r));
  }
  getRecons(): StatementReconciliation[] {
    return (this.db.prepare('SELECT json FROM recons').all() as { json: string }[]).map((r) => JSON.parse(r.json) as StatementReconciliation);
  }

  close(): void { this.db.close(); }
}
