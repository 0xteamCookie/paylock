// workspace.db: a rebuildable SQLite index over the run folders and the data/*.json lists. The files stay the source of
// truth; nothing here is written back. sync() re-reads only what changed (by file mtime and size), at most once per
// PAYLOCK_INDEX_TTL_MS (default 1000) unless this process knows something changed (a live run moved, or it wrote a list).
// Writes from other processes (the MCP server) land in the run folders and are picked up by that fingerprint check.
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import path from 'node:path';
import { emit, file, type WorkspaceEvent2, readList, type WorkspaceCtx } from './ctx.js';
import { encodeCursor, likeTerm, type Page, type PageQuery, type SortSpec } from './paging.js';
import { runAuditEntries, runDirs, runPayouts, summarise, workspaceEventEntries, type LiveRun } from './runs.js';
import { activeCase, activeSource } from './settings.js';
import { listVendors } from './vendors.js';
import type { AuditEntry, InboxItem, Notice, Payout, RunSummary, Vendor } from './types.js';

const SCHEMA_VERSION = 1;
const RUN_FILES = ['meta.json', 'audit.json', 'decisions.json', 'provisional.json', 'state.sqlite'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, startedAt TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, status TEXT NOT NULL, trigger TEXT NOT NULL, payments INTEGER NOT NULL, live INTEGER NOT NULL, fp TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS runs_started ON runs (startedAt, id);
CREATE INDEX IF NOT EXISTS runs_status ON runs (status, startedAt, id);
CREATE INDEX IF NOT EXISTS runs_trigger ON runs (trigger, startedAt, id);
CREATE INDEX IF NOT EXISTS runs_name ON runs (name, id);
CREATE TABLE IF NOT EXISTS payouts (uid TEXT PRIMARY KEY, runId TEXT NOT NULL, rowId INTEGER NOT NULL, vendorId TEXT NOT NULL, vendorName TEXT NOT NULL COLLATE NOCASE, rail TEXT NOT NULL, status TEXT NOT NULL, updatedAt TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS payouts_updated ON payouts (updatedAt, uid);
CREATE INDEX IF NOT EXISTS payouts_run ON payouts (runId, rowId, uid);
CREATE INDEX IF NOT EXISTS payouts_status ON payouts (status, updatedAt, uid);
CREATE INDEX IF NOT EXISTS payouts_rail ON payouts (rail, updatedAt, uid);
CREATE INDEX IF NOT EXISTS payouts_vendor ON payouts (vendorId, status, updatedAt);
CREATE INDEX IF NOT EXISTS payouts_vname ON payouts (vendorName, uid);
CREATE TABLE IF NOT EXISTS audit (uid TEXT PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, runId TEXT, detail TEXT NOT NULL, hash TEXT, src TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at, uid);
CREATE INDEX IF NOT EXISTS audit_run ON audit (runId, at, uid);
CREATE INDEX IF NOT EXISTS audit_actor ON audit (actor, at, uid);
CREATE INDEX IF NOT EXISTS audit_action ON audit (action, at, uid);
CREATE INDEX IF NOT EXISTS audit_src ON audit (src);
CREATE TABLE IF NOT EXISTS vendors (id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, flagged INTEGER NOT NULL, createdOn TEXT NOT NULL, lastPaid TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vendors_name ON vendors (name, id);
CREATE INDEX IF NOT EXISTS vendors_flagged ON vendors (flagged, name, id);
CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, receivedAt TEXT NOT NULL, vendorId TEXT NOT NULL, flagged INTEGER NOT NULL, subject TEXT NOT NULL, fromAddr TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS inbox_received ON inbox (receivedAt, id);
CREATE INDEX IF NOT EXISTS inbox_vendor ON inbox (vendorId, receivedAt, id);
CREATE INDEX IF NOT EXISTS inbox_flagged ON inbox (flagged, receivedAt, id);
CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, read INTEGER NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS notices_at ON notices (at, id);
CREATE INDEX IF NOT EXISTS notices_kind ON notices (kind, at, id);
CREATE INDEX IF NOT EXISTS notices_read ON notices (read, at, id);
`;

const APPROVALS_SCHEMA = `
CREATE TABLE IF NOT EXISTS approvals (uid TEXT PRIMARY KEY, runId TEXT NOT NULL, tool TEXT NOT NULL, status TEXT NOT NULL, requestedAt TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS approvals_req ON approvals (requestedAt, uid);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals (status, requestedAt, uid);
CREATE INDEX IF NOT EXISTS approvals_run ON approvals (runId, requestedAt, uid);
CREATE INDEX IF NOT EXISTS approvals_tool ON approvals (tool, requestedAt, uid);
`;

const TABLES = ['runs', 'payouts', 'audit', 'vendors', 'inbox', 'notices', 'kv'];

function stamp(f: string): string {
  try {
    const s = statSync(f);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return '-';
  }
}

export interface Where { sql: string[]; params: SQLInputValue[] }
export const where = (): Where => ({ sql: [], params: [] });
export function add(w: Where, sql: string, ...params: SQLInputValue[]): void {
  w.sql.push(sql);
  w.params.push(...params);
}
export const like = (w: Where, cols: string[], q: string | undefined): void => {
  if (q) add(w, `(${cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`, ...cols.map(() => likeTerm(q)));
};

export class WorkspaceDb {
  readonly db: DatabaseSync;
  private lastSync = 0;
  private liveSig = '';
  private vendorSig = '';
  private payoutGen = 0;
  private changed = new Set<string>();

  constructor(readonly dbFile: string) {
    mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new DatabaseSync(dbFile);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    const v = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='kv'").get() ? (this.db.prepare("SELECT v FROM kv WHERE k='schema'").get() as { v: string } | undefined)?.v : undefined;
    if (v !== undefined && v !== String(SCHEMA_VERSION)) this.dropAll();
    this.db.exec(SCHEMA + APPROVALS_SCHEMA);
    this.db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES('schema',?)").run(String(SCHEMA_VERSION));
  }

  private dropAll(): void {
    for (const t of TABLES) this.db.exec(`DROP TABLE IF EXISTS ${t}`);
    this.db.exec('DROP TABLE IF EXISTS approvals');
  }

  close(): void {
    this.db.close();
  }

  /** Forget everything and rebuild from the files. */
  reset(): void {
    this.dropAll();
    this.db.exec(SCHEMA + APPROVALS_SCHEMA);
    this.db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES('schema',?)").run(String(SCHEMA_VERSION));
    this.lastSync = 0;
    this.liveSig = '';
    this.vendorSig = '';
  }

  private kvGet(k: string): string | undefined {
    return (this.db.prepare('SELECT v FROM kv WHERE k=?').get(k) as { v: string } | undefined)?.v;
  }
  private kvSet(k: string, v: string): void {
    this.db.prepare('INSERT OR REPLACE INTO kv(k,v) VALUES(?,?)').run(k, v);
  }

  private tx(f: () => void): void {
    this.db.exec('BEGIN');
    try {
      f();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private runFingerprint(ctx: WorkspaceCtx, id: string): string {
    const dir = path.join(ctx.runsDir, id);
    return RUN_FILES.map((f) => stamp(path.join(dir, f))).join('|');
  }

  sync(ctx: WorkspaceCtx, live: Map<string, LiveRun>, force = false): void {
    const ttl = Number(ctx.env.PAYLOCK_INDEX_TTL_MS ?? 1000);
    const sig = [...live].map(([id, l]) => `${id}:${l.finished}:${l.error}:${l.pendingApprovals}`).join(',');
    const nowMs = Date.now();
    if (!force && !ctx.state.dirty && sig === this.liveSig && nowMs - this.lastSync < ttl) return;
    const dirty = ctx.state.dirty === true;
    ctx.state.dirty = false;
    this.liveSig = sig;
    this.lastSync = nowMs;

    const known = new Map<string, { fp: string; live: number; status: string }>();
    for (const r of this.db.prepare('SELECT id, fp, live, status FROM runs').all() as { id: string; fp: string; live: number; status: string }[]) known.set(r.id, r);
    const dirs = runDirs(ctx);
    const ids = new Set([...dirs, ...live.keys()]);

    this.tx(() => {
      for (const id of known.keys()) if (!ids.has(id)) this.removeRun(id);
      for (const id of ids) {
        const prev = known.get(id);
        const fp = existsSync(path.join(ctx.runsDir, id)) ? this.runFingerprint(ctx, id) : '';
        const changed = !prev || prev.fp !== fp;
        if (!changed && !live.has(id) && !prev.live && prev.status !== 'running') continue;
        this.refreshRun(ctx, id, fp, live.get(id), changed);
      }
      this.syncFiles(ctx, dirty);
    });
    const ch = [...this.changed];
    this.changed.clear();
    for (const n of ch) emit(ctx, { type: `${n}.changed` } as WorkspaceEvent2);
  }

  private removeRun(id: string): void {
    this.db.prepare('DELETE FROM runs WHERE id=?').run(id);
    this.changed.add('runs').add('payouts').add('audit');
    if (this.db.prepare('DELETE FROM payouts WHERE runId=?').run(id).changes) this.payoutGen++;
    this.db.prepare("DELETE FROM audit WHERE runId=? AND src='run'").run(id);
  }

  private refreshRun(ctx: WorkspaceCtx, id: string, fp: string, live: LiveRun | undefined, filesChanged: boolean): void {
    const s = summarise(ctx, id, live);
    if (!s) {
      this.removeRun(id);
      return;
    }
    const before = (this.db.prepare('SELECT json FROM runs WHERE id=?').get(id) as { json: string } | undefined)?.json;
    const json = JSON.stringify(s);
    if (before !== json) this.changed.add('runs');
    this.db.prepare('INSERT OR REPLACE INTO runs(id,startedAt,name,status,trigger,payments,live,fp,json) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, s.startedAt, s.name, s.status, s.trigger, s.payments, live ? 1 : 0, fp, json);
    if (!filesChanged) return;

    if (this.db.prepare('DELETE FROM payouts WHERE runId=?').run(id).changes) this.payoutGen++;
    this.changed.add('payouts').add('audit');
    const ins = this.db.prepare('INSERT OR REPLACE INTO payouts(uid,runId,rowId,vendorId,vendorName,rail,status,updatedAt,json) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const p of runPayouts(ctx, id)) {
      ins.run(`${id}:${String(p.rowId).padStart(8, '0')}`, id, p.rowId, p.vendorId, p.vendorName, p.rail, p.status, p.updatedAt, JSON.stringify(p));
      this.payoutGen++;
    }

    this.db.prepare("DELETE FROM audit WHERE runId=? AND src='run'").run(id);
    const a = this.db.prepare("INSERT OR REPLACE INTO audit(uid,at,actor,action,runId,detail,hash,src) VALUES(?,?,?,?,?,?,?,'run')");
    runAuditEntries(ctx, id).forEach((e, i) => a.run(`${id}:${String(i).padStart(6, '0')}`, e.at, e.actor, e.action, id, e.detail, e.hash ?? null));
  }

  private syncFiles(ctx: WorkspaceCtx, dirty: boolean): void {
    const changed = (name: string): boolean => {
      const fp = stamp(file(ctx, name));
      if (this.kvGet(`fp:${name}`) === fp && !dirty) return false;
      this.kvSet(`fp:${name}`, fp);
      return true;
    };
    if (changed('events.json')) {
      this.changed.add('audit');
      this.db.exec("DELETE FROM audit WHERE src='events'");
      const a = this.db.prepare("INSERT OR REPLACE INTO audit(uid,at,actor,action,runId,detail,hash,src) VALUES(?,?,?,?,?,?,?,'events')");
      const seen = new Map<string, number>();
      for (const e of workspaceEventEntries(ctx)) {
        const n = seen.get(e.at) ?? 0;
        seen.set(e.at, n + 1);
        a.run(`ev:${e.at}:${String(n).padStart(4, '0')}`, e.at, e.actor, e.action, e.runId ?? null, e.detail, e.hash ?? null);
      }
    }
    if (changed('inbox.json')) {
      this.changed.add('inbox');
      this.db.exec('DELETE FROM inbox');
      const ins = this.db.prepare('INSERT OR REPLACE INTO inbox(id,receivedAt,vendorId,flagged,subject,fromAddr,json) VALUES(?,?,?,?,?,?,?)');
      for (const i of readList<InboxItem>(ctx, 'inbox.json')) ins.run(i.id, i.receivedAt ?? '', i.vendorId ?? '', i.action === 'vendor_flagged' ? 1 : 0, i.subject ?? '', i.from ?? '', JSON.stringify(i));
    }
    if (changed('notifications.json')) {
      this.changed.add('notifications');
      this.db.exec('DELETE FROM notices');
      const ins = this.db.prepare('INSERT OR REPLACE INTO notices(id,at,kind,read,json) VALUES(?,?,?,?,?)');
      for (const { key: _k, ...n } of readList<Notice & { key?: string }>(ctx, 'notifications.json')) ins.run(n.id, n.at, n.kind, n.read ? 1 : 0, JSON.stringify(n));
    }
  }

  /** The vendor table follows the active case, the flag file, payouts and the calendar day. */
  async syncVendors(ctx: WorkspaceCtx): Promise<void> {
    const c = await activeCase(ctx);
    const sig = `${activeSource(ctx)}|${c ? ctx.state.caseCache?.at : '-'}|${stamp(file(ctx, 'vendor-flags.json'))}|${this.payoutGen}|${ctx.now().toISOString().slice(0, 10)}|${c ? c.vendors.length : 0}`;
    if (sig === this.vendorSig) return;
    const first = this.vendorSig === '';
    this.vendorSig = sig;
    const lastPaid = new Map<string, string>();
    for (const r of this.db.prepare("SELECT vendorId, MAX(updatedAt) AS at FROM payouts WHERE status IN ('paid','sent') GROUP BY vendorId").all() as { vendorId: string; at: string }[]) lastPaid.set(r.vendorId, r.at);
    const vendors = await listVendors(ctx, lastPaid);
    this.tx(() => {
      this.db.exec('DELETE FROM vendors');
      const ins = this.db.prepare('INSERT OR REPLACE INTO vendors(id,name,flagged,createdOn,lastPaid,json) VALUES(?,?,?,?,?,?)');
      for (const v of vendors) ins.run(v.id, v.name, v.flags.length ? 1 : 0, v.createdOn ?? '', v.lastPaid ?? '', JSON.stringify(v));
    });
    if (!first) emit(ctx, { type: 'vendors.changed' });
  }

  /** Runs the keyset query for one table: filters, stable sort on (column, uid), a page of rows and the filtered total. */
  page<T>(table: string, spec: SortSpec, uid: string, w: Where, q: PageQuery, cols = 'json', map?: (row: Record<string, unknown>) => T): Page<T> {
    const col = spec.cols[q.sort]!;
    const dir = q.desc ? 'DESC' : 'ASC';
    const cmp = q.desc ? '<' : '>';
    const clauses = [...w.sql];
    const params = [...w.params];
    if (q.cursor) {
      clauses.push(`(${col} ${cmp} ? OR (${col} = ? AND ${uid} ${cmp} ?))`);
      params.push(q.cursor[0], q.cursor[0], q.cursor[1]);
    }
    const base = w.sql.length ? ` WHERE ${w.sql.join(' AND ')}` : '';
    const where_ = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const total = q.mode === 'page' ? (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}${base}`).get(...w.params) as { n: number }).n : 0;
    const take = q.limit < 0 ? -1 : q.limit + 1;
    const rows = this.db.prepare(`SELECT ${uid} AS _uid, ${col} AS _key, ${cols} FROM ${table}${where_} ORDER BY ${col} ${dir}, ${uid} ${dir} LIMIT ${take}`).all(...params) as Record<string, unknown>[];
    const more = q.limit >= 0 && rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return {
      items: slice.map((r) => (map ? map(r) : (JSON.parse(String(r.json)) as T))),
      nextCursor: more && last ? encodeCursor(`${q.desc ? '-' : ''}${q.sort}`, last._key as string | number, String(last._uid)) : null,
      total,
    };
  }
}

export function getIndex(ctx: WorkspaceCtx): WorkspaceDb {
  return (ctx.state.index ??= new WorkspaceDb(path.join(ctx.dataDir, 'workspace.db')));
}

/** Drops the index and rebuilds it from the run folders and data files. */
export async function reindex(ctx: WorkspaceCtx, live: Map<string, LiveRun> = new Map()): Promise<Record<string, number>> {
  const idx = getIndex(ctx);
  idx.reset();
  idx.sync(ctx, live, true);
  await idx.syncVendors(ctx);
  const count = (t: string) => (idx.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  return Object.fromEntries(['runs', 'payouts', 'audit', 'vendors', 'inbox', 'notices'].map((t) => [t, count(t)]));
}

export function deleteIndexFile(ctx: WorkspaceCtx): void {
  ctx.state.index?.close();
  delete ctx.state.index;
  for (const s of ['', '-wal', '-shm']) rmSync(path.join(ctx.dataDir, `workspace.db${s}`), { force: true });
}

export type { AuditEntry, Payout, RunSummary, Vendor };
