import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockBank } from '../src/bank/mock.js';
import { buildCard } from '../src/card.js';
import { proposeDecisions, readDecisions } from '../src/gate.js';
import { assertNotDenied, recordDenial, releasePayments, updateVendorBank } from '../src/release.js';
import type { Store } from '../src/store.js';
import { deps, fixtureCase, tmpStore } from './helpers.js';

async function setup(): Promise<Store> {
  const input = fixtureCase();
  const { store } = tmpStore(input);
  await proposeDecisions({ runId: store.runId, runDir: store.runDir, input, proposals: [], findings: [], extractions: [], deps: deps(input) });
  return store;
}
const bank = (s: Store) => () => new MockBank(s.db);
/** The card as propose_decisions hands it out. Rows that cannot be paid are left off the card, so the server's own checks fire. */
function card(s: Store, rowIds: number[]) {
  const d = readDecisions(s.runDir);
  const ok = d ? rowIds.filter((id) => { const x = d.result.decisions.find((y) => y.rowId === id); return x && x.decision !== 'HOLD'; }) : [];
  const c = d && ok.length ? buildCard(d, s.getCase(), ok) : { rowIds: [], dualApproval: false, payments: [], total: '', excluded: { count: 0, rows: [] }, decisionsHash: '' };
  return { ...c, rowIds: [...new Set(rowIds)].sort((a, b) => a - b) };
}

describe('release_payments', () => {
  it('pays the payable amount and writes bank_upload.csv and the payout ledger', async () => {
    const s = await setup();
    const r = await releasePayments(s, card(s, [2, 1]), bank(s));
    expect(r.released.map((x) => [x.rowId, x.amount, x.status])).toEqual([[1, 100000, 'SUCCESS'], [2, 180000, 'SUCCESS']]);
    const csv = fs.readFileSync(path.join(s.runDir, 'bank_upload.csv'), 'utf8').trim().split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[2]).toContain('1800.00');
    expect(s.allPayouts()).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(path.join(s.runDir, 'audit.json'), 'utf8')).payouts).toHaveLength(2);
  });
  it('refuses a HOLD row', async () => {
    const s = await setup();
    await expect(releasePayments(s, card(s, [3]), bank(s))).rejects.toThrow(/HOLD/);
  });
  it('refuses rows that are not in decisions.json', async () => {
    const s = await setup();
    await expect(releasePayments(s, card(s, [99]), bank(s))).rejects.toThrow(/not in decisions/);
  });
  it('refuses before the gate has run', async () => {
    const { store } = tmpStore();
    await expect(releasePayments(store, card(store, [1]), bank(store))).rejects.toThrow(/No decisions.json/);
  });
  it('refuses a card whose amount, name, account, total, rows or hash differ from decisions.json', async () => {
    const s = await setup();
    const c = card(s, [2]);
    const bad = (mut: (x: ReturnType<typeof card>) => void, re: RegExp) => {
      const x = structuredClone(c);
      mut(x);
      return expect(releasePayments(s, x, bank(s))).rejects.toThrow(re);
    };
    await bad((x) => { x.payments[0]!.amount = '2,000.00'; }, /amount for row 2.*expected INR 1,800.00/);
    await bad((x) => { x.payments[0]!.vendor = 'Someone Else'; }, /vendor name/);
    await bad((x) => { x.payments[0]!.account = 'XXXX0000'; }, /account for row 2/);
    await bad((x) => { x.total = '1.00'; }, /total/);
    await bad((x) => { x.decisionsHash = 'abc'; }, /hash/);
    await bad((x) => { x.excluded = { count: 0, rows: [] }; }, /excluded/);
    await bad((x) => { x.rowIds = [1, 2]; }, /rows on the card/);
    await expect(releasePayments(s, c, bank(s))).resolves.toMatchObject({ released: [{ rowId: 2, amount: 180000 }] });
  });
  it('builds a readable card: Indian grouping, last 4 digits only, total and held rows', async () => {
    const s = await setup();
    const c = card(s, [1, 4]);
    expect(c.payments[0]).toEqual({ rowId: 1, vendor: 'Vendor V1 Pvt Ltd', currency: 'INR', amount: '1,000.00', account: 'XXXX9012' });
    expect(c.payments[1]!.amount).toBe('50,000.00');
    expect(c.total).toBe('51,000.00');
    expect(c.excluded.count).toBe(1);
    expect(c.excluded.rows[0]).toMatchObject({ rowId: 3 });
    expect(JSON.stringify(c)).not.toContain('123456789012');
  });
  it('refuses a card made before decisions were written again', async () => {
    const s = await setup();
    const c = card(s, [1]);
    const input = s.getCase();
    await new Promise((r) => setTimeout(r, 5));
    await proposeDecisions({ runId: s.runId, runDir: s.runDir, input, proposals: [], findings: [], extractions: [], deps: deps(input) });
    await expect(releasePayments(s, c, bank(s))).rejects.toThrow(/hash/);
  });
  it('refuses auto-approved runs on a real bank, allows them on the mock bank', async () => {
    const s = await setup();
    fs.writeFileSync(path.join(s.runDir, 'eval_auto_approve'), '1');
    await expect(releasePayments(s, card(s, [1]), bank(s), 'cashfree')).rejects.toThrow(/mock bank/);
    await expect(releasePayments(s, card(s, [1]), bank(s), 'mock')).resolves.toMatchObject({ released: [{ rowId: 1 }] });
  });
  it('is idempotent on runId + sorted rowIds and never pays twice', async () => {
    const s = await setup();
    const a = await releasePayments(s, card(s, [1, 5]), bank(s));
    const b = await releasePayments(s, card(s, [5, 1]), bank(s));
    expect(b.idempotentReplay).toBe(true);
    expect(b.released.map((x) => x.payoutId)).toEqual(a.released.map((x) => x.payoutId));
    expect(fs.readFileSync(path.join(s.runDir, 'bank_upload.csv'), 'utf8').trim().split('\n')).toHaveLength(3);
    await expect(releasePayments(s, card(s, [1]), bank(s))).rejects.toThrow(/already paid/);
  });
  it('makes dual-approval rows go in their own call', async () => {
    const s = await setup();
    await expect(releasePayments(s, card(s, [1, 4]), bank(s))).rejects.toThrow(/dual approval/);
    const r = await releasePayments(s, card(s, [4]), bank(s));
    expect(r.dualApproved).toBe(true);
    const n = await releasePayments(s, card(s, [1]), bank(s));
    expect(n.dualApproved).toBe(false);
  });
  it('does not pay a row whose account fails verification', async () => {
    const s = await setup();
    const r = await releasePayments(s, card(s, [6]), bank(s));
    expect(r.released).toHaveLength(0);
    expect(r.failed[0]).toMatchObject({ rowId: 6, status: 'FAILED', reason: 'INVALID_ACCOUNT' });
  });
  it('refuses a row held with hold_payment after decisions were written', async () => {
    const s = await setup();
    s.addHold(1, 'check with vendor');
    await expect(releasePayments(s, card(s, [1]), bank(s))).rejects.toThrow(/hold/);
  });
  it('refuses when bank details changed after the decisions', async () => {
    const s = await setup();
    await new Promise((r) => setTimeout(r, 5));
    updateVendorBank(s, { vendorId: 'V1', account: '555012345678', ifscOrIban: 'ICIC0004321', callbackEvidence: 'Called +91 98xxxx from vendor master on 14 Dec; confirmed.' }, { validateIfsc: () => true, validateIban: () => false });
    await expect(releasePayments(s, card(s, [1]), bank(s))).rejects.toThrow(/changed after/);
  });
});

describe('denials and vendor bank', () => {
  it('returns "denied earlier; do not retry" for the same payload', async () => {
    const s = await setup();
    recordDenial(s, 'paylock__release_payments', { runId: s.runId, ...card(s, [1, 5]), approverNote: 'x' }, 'not today');
    await expect(releasePayments(s, card(s, [5, 1]), bank(s))).rejects.toThrow(/denied earlier.*do not retry/);
    expect(() => assertNotDenied(s, 'release_payments', { runId: s.runId, rowIds: [2] })).not.toThrow();
  });
  it('update_vendor_bank is refused without callback evidence', async () => {
    const s = await setup();
    const v = { validateIfsc: () => true, validateIban: () => false };
    expect(() => updateVendorBank(s, { vendorId: 'V1', account: '555012345678', ifscOrIban: 'ICIC0004321', callbackEvidence: ' ' }, v)).toThrow(/callbackEvidence/);
    const r = updateVendorBank(s, { vendorId: 'V1', account: '555012345678', ifscOrIban: 'ICIC0004321', callbackEvidence: 'Called vendor on number in master; confirmed.' }, v);
    expect(r.previous.account).toBe('123456789012');
    expect(s.getCase().vendors.find((x) => x.vendorId === 'V1')!.account).toBe('555012345678');
  });
});
