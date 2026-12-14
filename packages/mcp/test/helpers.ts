import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseInput, DecisionKind, PaymentDecision, RunResult, Vendor } from '../../core/src/types.js';
import type { GateDeps } from '../src/gate.js';
import { Store } from '../src/store.js';

const DOMAINS: Record<string, string> = { V1: 'v1.example', V2: 'bluefin.example', V3: 'northwind.example', V4: 'orchid.example', V5: 'granite.example', V6: 'harbor.example' };
const src = (file: string) => ({ file });

export function vendor(id: string, extra: Partial<Vendor> = {}): Vendor {
  return {
    vendorId: id, name: `Vendor ${id} Pvt Ltd`, status: 'active', panStatus: 'operative', account: '123456789012',
    ifscOrIban: 'HDFC0001234', emailDomain: DOMAINS[id] ?? `${id.toLowerCase()}.example`, msmeCategory: 'none', resident: true, source: src('vendors.csv'), ...extra,
  };
}

export function fixtureCase(caseDir = os.tmpdir()): CaseInput {
  const pay = (rowId: number, vendorId: string, amount: number, account = '123456789012') => ({
    rowId, vendorId, invoiceRefs: [`INV-${rowId}`], amount, currency: 'INR' as const, account, ifscOrIban: 'HDFC0001234', mode: 'NEFT' as const, source: src('payment_run.csv'),
  });
  return {
    caseDir,
    payments: [pay(1, 'V1', 100000), pay(2, 'V2', 200000), pay(3, 'V3', 300000), pay(4, 'V4', 5000000), pay(5, 'V5', 150000, '7766666351000'), pay(6, 'V6', 90000, '99991190')],
    vendors: ['V1', 'V2', 'V3', 'V4', 'V5', 'V6'].map((v) => vendor(v)),
    ledger: [],
    inbox: [{
      id: 'msg1.eml', from: 'x <ap@v1.example>', fromAddress: 'ap@v1.example', fromDomain: 'v1.example', date: '2026-12-10T10:00:00Z',
      subject: 'Change of bank', text: 'Please pay to our NEW account 55501234 from today.\nRegards,  V1', attachments: [], source: src('inbox/msg1.eml'),
    }, {
      id: 'msg2.eml', from: 'y <ap@bluefin.example>', fromAddress: 'ap@bluefin.example', fromDomain: 'bluefin.example', date: '2026-12-10T10:00:00Z',
      subject: 'Invoice question', text: 'Our new account is 8812. Kind regards.', attachments: [], source: src('inbox/msg2.eml'),
    }],
    documents: [],
    policy: { runDate: '2026-12-14' } as CaseInput['policy'],
    mappingNotes: [],
    inputProblems: [],
  };
}

/** Fake code result per row: V1 RELEASE, V2 ADJUST (pays 180000), V3 HOLD, V4 RELEASE needing dual approval, V5/V6 RELEASE. */
export function fakeRunChecks(input: CaseInput, ctx: { findings: unknown[] }): RunResult {
  const table: Record<number, { d: DecisionKind; payable: number; dual?: boolean; reason?: PaymentDecision['primaryReason'] }> = {
    1: { d: 'RELEASE', payable: 100000 },
    2: { d: 'ADJUST', payable: 180000, reason: 'AMOUNT_ADJUSTED' },
    3: { d: 'HOLD', payable: 300000, reason: 'BANK_MISMATCH' },
    4: { d: 'RELEASE', payable: 5000000, dual: true },
    5: { d: 'RELEASE', payable: 150000 },
    6: { d: 'RELEASE', payable: 90000 },
  };
  const decisions: PaymentDecision[] = input.payments.map((p) => {
    const t = table[p.rowId]!;
    // a bank-change finding about the vendor makes code hold the row (stands in for C14)
    const hit = (ctx.findings as { kind: string; vendorId?: string }[]).some((f) => f.kind === 'bank_change_request' && f.vendorId === p.vendorId);
    return {
      rowId: p.rowId, vendorId: p.vendorId, decision: hit ? 'HOLD' : t.d, primaryReason: hit ? 'UNVERIFIED_BANK_CHANGE' : t.reason,
      requestedAmount: p.amount, payableAmount: t.payable, currency: p.currency,
      hits: hit ? [{ check: 'C14' as const, code: 'UNVERIFIED_BANK_CHANGE' as const, severity: 'hold' as const, message: 'Bank change asked.', sources: [], origin: 'agent' as const }] : [], flags: [], needsDualApproval: !!t.dual,
    };
  });
  return { caseDir: input.caseDir, runDate: input.policy.runDate, decisions, runFlags: [], reconciliations: [], totals: { release: 0, adjust: 0, hold: 0, savedByAdjust: 0 } };
}

export function deps(input: CaseInput): GateDeps {
  return {
    runChecks: fakeRunChecks as GateDeps['runChecks'],
    getSourceText: async (file) => {
      const m = input.inbox.find((x) => x.source.file === file || x.id === file);
      return m ? `${m.subject}\n${m.text}` : undefined;
    },
  };
}

export function tmpStore(input = fixtureCase()): { store: Store; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-test-'));
  const store = new Store('runtest01', root);
  store.setCase(input);
  return { store, root };
}
