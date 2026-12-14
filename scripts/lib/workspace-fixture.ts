// Generates a synthetic workspace (run folders, data lists, vendor master) for the load test and the index tests.
import fs from 'node:fs';
import path from 'node:path';
import type { CaseInput } from '../../packages/core/src/types.js';
import { DatabaseSync } from 'node:sqlite';
import { Store, type PayoutRecord } from '../../packages/mcp/src/store.js';

export interface FixtureSize { runs: number; audit: number; vendors: number; payoutsPerRun?: number }
export interface Fixture { runsDir: string; dataDir: string; runIds: string[]; vendorIds: string[]; loadCase: () => Promise<CaseInput> }

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const stamp = (t: Date) => t.toISOString().replace(/[-:T]/g, '').slice(0, 14);

export function makeVendors(n: number, now = new Date('2026-12-14T00:00:00Z')): CaseInput['vendors'] {
  return Array.from({ length: n }, (_, i) => ({
    vendorId: `V${pad(i, 5)}`, name: `Vendor ${pad(i, 5)} ${['Ltd', 'LLC', 'GmbH', 'Pvt'][i % 4]}`, status: 'ACTIVE', panStatus: 'VALID',
    account: `00${pad(i, 10)}`, ifscOrIban: `HDFC0${pad(i % 1000, 6)}`, emailDomain: `v${i}.example`, msmeCategory: 'NONE', resident: true,
    ...(i % 7 ? { bankVerifiedOn: '2026-01-01' } : {}),
    createdOn: new Date(now.getTime() - (i % 400) * 86_400_000).toISOString().slice(0, 10),
    source: { file: 'vendors.csv', row: i + 2 },
  })) as unknown as CaseInput['vendors'];
}

export function generateWorkspace(root: string, size: FixtureSize): Fixture {
  const runsDir = path.join(root, 'runs');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(runsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const vendors = makeVendors(size.vendors);
  const caseInput = { vendors, payments: [], policy: {} } as unknown as CaseInput;
  const perRun = Math.ceil(size.audit / size.runs);
  const payoutsPerRun = size.payoutsPerRun ?? 3;
  const base = Date.parse('2026-01-01T00:00:00Z');
  const runIds: string[] = [];
  const triggers = ['upload', 'schedule', 'connector', 'manual'];
  const rails = ['cashfree', 'wise', 'increase', 'airwallex'];

  const tpl = path.join(root, 'template.sqlite');
  fs.mkdirSync(path.join(root, 'tpl'));
  const ts = new Store('template', path.join(root, 'tpl'));
  ts.setCase(caseInput);
  ts.db.close();
  fs.copyFileSync(path.join(root, 'tpl', 'template', 'state.sqlite'), tpl);

  for (let i = 0; i < size.runs; i++) {
    const t = new Date(base + i * 60_000 * 7);
    const id = `${stamp(t)}-${pad(i, 6)}`;
    runIds.push(id);
    const dir = path.join(runsDir, id);
    fs.mkdirSync(dir);
    const at = (s: number) => new Date(t.getTime() + s * 1000).toISOString();
    const decisions = Array.from({ length: payoutsPerRun }, (_, r) => ({
      rowId: r + 1, vendorId: vendors[(i * 3 + r) % vendors.length]!.vendorId, decision: r % 3 === 2 ? 'HOLD' : 'RELEASE',
      requestedAmount: 100000 * (r + 1), payableAmount: r % 3 === 2 ? 0 : 100000 * (r + 1), currency: 'INR', hits: [], flags: [], needsDualApproval: false,
    }));
    const paid = i % 5 !== 0;
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ name: `Supplier run ${i}`, trigger: triggers[i % 4], source: 'samples/global-run', model: 'sonnet', startedAt: at(0), finishedAt: at(300) }));
    fs.writeFileSync(path.join(dir, 'decisions.json'), JSON.stringify({ runId: id, writtenAt: at(120), result: { decisions }, overrides: [], rejectedFindings: [] }));
    const events = Array.from({ length: Math.max(0, perRun - 2 - (paid ? payoutsPerRun : 0)) }, (_, k) => ({ at: at(k % 290), kind: `step_${k % 12}`, caseDir: '' }));
    fs.writeFileSync(path.join(dir, 'audit.json'), JSON.stringify({
      runId: id, startedAt: at(0), updatedAt: at(300),
      decisions: [{ at: at(120), rows: decisions.map((d) => ({ rowId: d.rowId, decision: d.decision })) }],
      approvals: paid ? [{ at: at(200), tool: 'release_payments', outcome: 'approved' }] : [],
      payouts: paid ? decisions.filter((d) => d.decision !== 'HOLD').map((d) => ({ at: at(210), rowId: d.rowId, vendorId: d.vendorId, amount: d.payableAmount, currency: 'INR', status: 'SUCCESS', provider: rails[i % 4] })) : [],
      emails: [], events,
    }));
    fs.copyFileSync(tpl, path.join(dir, 'state.sqlite'));
    if (paid) {
      const db = new DatabaseSync(path.join(dir, 'state.sqlite'));
      db.exec('PRAGMA synchronous=OFF; BEGIN');
      const ins = db.prepare('INSERT INTO payouts(rowId,json) VALUES(?,?)');
      for (const d of decisions) if (d.decision !== 'HOLD') ins.run(d.rowId, JSON.stringify({ runId: id, rowId: d.rowId, vendorId: d.vendorId, amount: d.payableAmount, currency: 'INR', payoutId: `P${i}-${d.rowId}`, status: 'SUCCESS', provider: rails[i % 4]!, at: at(210) } satisfies PayoutRecord));
      db.exec('COMMIT');
      db.close();
    }
  }

  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const write = (name: string, v: unknown) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(v));
  write('events.json', Array.from({ length: 500 }, (_, i) => ({ at: new Date(t0 + i * 60_000).toISOString(), actor: i % 3 ? 'code' : 'owner', action: 'run_started', runId: runIds[i % runIds.length], detail: `Run ${i} started.` })));
  write('notifications.json', Array.from({ length: 500 }, (_, i) => ({ id: `n_${pad(i, 6)}`, at: new Date(t0 + i * 60_000).toISOString(), kind: ['run_ready', 'vendor_flagged', 'payout_failed', 'watchdog'][i % 4], title: `Notice ${i}`, body: 'Body', read: i % 2 === 0, channels: ['in_app'], key: `k${i}` })));
  write('inbox.json', Array.from({ length: 500 }, (_, i) => ({ id: `m_${pad(i, 6)}`, receivedAt: new Date(t0 + i * 60_000).toISOString(), from: `a${i}@v${i % 50}.example`, subject: `Bank details ${i}`, vendorId: `V${pad(i % size.vendors, 5)}`, signals: [], action: i % 5 === 0 ? 'vendor_flagged' : 'none', excerpt: 'Please update' })));
  write('vendor-flags.json', []);
  return { runsDir, dataDir, runIds, vendorIds: vendors.map((v) => v.vendorId), loadCase: async () => caseInput };
}
