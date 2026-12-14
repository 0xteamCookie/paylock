import type { RunEvent } from '../lib/types';
import { decisions, payments } from './result';

/** Mock event script. It emits the same normalised RunEvent shape the agent API streams. */
export type Emit = (e: RunEvent) => void;
export type Wait = (ms: number) => Promise<void>;
export type WaitApproval = (toolCallId: string) => Promise<'allow' | 'deny'>;

const RUN_ID = 'mock-run';
let cost = 0;
let tokensIn = 0;
let tokensOut = 0;

export async function runScript(emit: Emit, wait: Wait, waitApproval: WaitApproval): Promise<void> {
  cost = 0; tokensIn = 0; tokensOut = 0;
  let n = 0;
  const bump = (c: number, i: number, o: number) => { cost += c; tokensIn += i; tokensOut += o; };
  const say = async (thread: string, text: string, ms = 300) => {
    for (const part of text.match(/.{1,40}(\s|$)/g) ?? [text]) {
      emit({ kind: 'text', runId: RUN_ID, threadId: thread, delta: part });
      await wait(40);
    }
    await wait(ms);
  };
  const tool = async (thread: string, name: string, args: Record<string, unknown>, summary: string, ms = 600, c = 0.002) => {
    const id = `tc${++n}`;
    emit({ kind: 'toolCall', runId: RUN_ID, threadId: thread, id, name, args });
    await wait(ms);
    emit({ kind: 'toolResult', runId: RUN_ID, threadId: thread, id, content: summary, isError: false });
    bump(c, 1800, 120);
    return id;
  };

  emit({ kind: 'runStart', runId: RUN_ID, sessionId: 'mock-session', sessionUrl: 'http://127.0.0.1:8790/sessions/mock-session' });
  emit({ kind: 'status', runId: RUN_ID, status: 'running' });
  await wait(300);
  await say('main', 'I will load the case, run the code checks, then look at every vendor that looks suspicious.');
  await tool('main', 'load_case', { caseDir: 'samples/week-50' }, '12 payments, 12 vendors, 61 ledger rows, 4 emails, 12 invoices', 700);
  await tool('main', 'list_payments', { limit: 40 }, '12 rows, total 51,66,000.00', 500);
  await tool('main', 'list_documents', {}, '12 invoices (11 text PDFs, 1 photo), 4 emails', 400);
  await tool('main', 'parse_email', { file: 'inbox/northwind-urgent.eml' }, 'Reply-To differs, look-alike domain, urgency words', 600);
  await tool('main', 'parse_email', { file: 'inbox/indus-dispute.eml' }, 'Vendor says delivery was short', 500);
  await tool('main', 'run_checks', {}, '27 checks run: 5 holds, 3 adjustments, 4 flags', 900, 0.004);
  await say('main', 'Five vendors need a closer look. I am starting one sub-agent for each.');

  const subs: [string, string][] = [
    ['sub-northwind', 'Northwind Components (V004)'],
    ['sub-delta', 'Delta Tech Services (V005)'],
    ['sub-everest', 'Everest Steel Traders (V006)'],
    ['sub-indus', 'Indus Chemicals (V009)'],
    ['sub-lumen', 'Lumen Marketing LLP (V012)'],
  ];
  for (const [id, name] of subs) {
    emit({ kind: 'subagent', runId: RUN_ID, threadId: id, title: name, phase: 'start' });
    await wait(120);
  }
  const work: Record<string, () => Promise<void>> = {
    'sub-northwind': async () => {
      await tool('sub-northwind', 'get_vendor', { vendorId: 'V004' }, 'Bank verified 02-03-2026, domain northwind-components.com', 500);
      await tool('sub-northwind', 'vendor_history', { vendorId: 'V004' }, '9 payments, always to 60409988765432', 700);
      await tool('sub-northwind', 'read_document', { file: 'inbox/northwind-urgent.eml' }, 'Asks to pay a new account today, says not to call', 800);
      await say('sub-northwind', 'The email comes from a look-alike domain and asks to skip verification. This should be held.');
    },
    'sub-delta': async () => {
      await tool('sub-delta', 'vendor_history', { vendorId: 'V005' }, 'DT-1907 paid 07-12-2026, PMT-4431', 600);
      await tool('sub-delta', 'get_evidence', { rowId: 5 }, 'Ledger row 48 shows paid', 500);
      await say('sub-delta', 'Same invoice, same amount, already paid last week.');
    },
    'sub-everest': async () => {
      await tool('sub-everest', 'read_document', { file: 'invoices/everest-est-318.jpg' }, 'No text layer, needs vision', 600);
      await tool('sub-everest', 'record_extraction', { file: 'invoices/everest-est-318.jpg', total: '3,12,500' }, 'Code check failed: GSTIN check digit, total unclear', 1200, 0.012);
      await say('sub-everest', 'The photo is unclear and the GSTIN fails its check. I cannot verify the amount.');
    },
    'sub-indus': async () => {
      await tool('sub-indus', 'read_document', { file: 'inbox/indus-dispute.eml' }, 'Asks to hold: 40 of 50 drums received', 700);
      await tool('sub-indus', 'get_evidence', { rowId: 9 }, 'Invoice IC-6120 open, 2,64,000.00', 500);
      await say('sub-indus', 'A real dispute on this invoice. Hold it and reply to the vendor.');
    },
    'sub-lumen': async () => {
      await tool('sub-lumen', 'get_vendor', { vendorId: 'V012' }, 'Created 08-12-2026, no bank verification', 600);
      await tool('sub-lumen', 'vendor_history', { vendorId: 'V012' }, 'No earlier payments', 500);
      await say('sub-lumen', 'New vendor and a large first payment. I would not pay this.');
    },
  };
  await Promise.all(subs.map(async ([id]) => {
    await work[id]!();
    emit({ kind: 'subagent', runId: RUN_ID, threadId: id, title: '', phase: 'done', status: 'done' });
    bump(0.012, 5200, 380);
  }));

  await say('main', 'All five sub-agents reported. I proposed RELEASE for Northwind and Lumen because the emails looked fine, now the gate decides.');
  await tool('main', 'propose_decisions', { rows: decisions.map((d) => ({ rowId: d.rowId, decision: d.decision === 'HOLD' && (d.rowId === 4 || d.rowId === 12) ? 'RELEASE' : d.decision })) },
    'Gate held rows 4 and 12 that were proposed as RELEASE. Decisions saved to .runs/mock/decisions.json', 1100, 0.008);
  await say('main', 'The gate overrode two of my proposals. I will send supplier queries for the held rows.');
  for (const row of [4, 5, 6, 9]) {
    await tool('main', 'send_supplier_query', { rowId: row }, 'Query sent to the vendor contact in the master', 400);
  }
  await tool('main', 'hold_payment', { rowIds: [4, 5, 6, 9, 12] }, '5 payments held', 400);

  const batchA = payments.filter((p) => [1, 2, 3, 8, 10, 11].includes(p.rowId));
  const batchB = payments.filter((p) => p.rowId === 7);
  const args = (rows: typeof payments) => ({
    row_ids: rows.map((r) => r.rowId),
    payments: rows.map((r) => ({
      row_id: r.rowId, vendor_id: r.vendorId, amount: decisions.find((d) => d.rowId === r.rowId)?.payableAmount ?? r.amount,
      currency: 'INR', account: r.account, ifsc: r.ifscOrIban, mode: r.mode,
    })),
  });
  await say('main', 'Six payments are clean or corrected. Asking for your approval.');
  const idA = `tc${++n}`;
  emit({ kind: 'toolCall', runId: RUN_ID, threadId: 'main', id: idA, name: 'release_payments', args: args(batchA) });
  emit({ kind: 'approval', runId: RUN_ID, threadId: 'main', toolCallId: idA, name: 'release_payments', args: args(batchA) });
  const a = await waitApproval(idA);
  emit({ kind: 'toolResult', runId: RUN_ID, threadId: 'main', id: idA, isError: a !== 'allow',
    content: a === 'allow' ? '6 payments sent to the mock bank' : 'Rejected by the approver' });
  bump(0.004, 1500, 90);

  await say('main', a === 'allow' ? 'Done. One more payment is above the dual-approval limit.' : 'Understood, nothing from that batch was paid. One more payment needs a second approver.');
  const idB = `tc${++n}`;
  emit({ kind: 'toolCall', runId: RUN_ID, threadId: 'main', id: idB, name: 'release_payments', args: args(batchB) });
  emit({ kind: 'approval', runId: RUN_ID, threadId: 'main', toolCallId: idB, name: 'release_payments', args: args(batchB) });
  const b = await waitApproval(idB);
  emit({ kind: 'toolResult', runId: RUN_ID, threadId: 'main', id: idB, isError: b !== 'allow',
    content: b === 'allow' ? '1 payment sent to the mock bank' : 'Rejected by the approver' });
  bump(0.003, 1500, 90);

  await say('main', 'The run is finished. Held rows are listed in the Decisions screen with the evidence.');
  // Top the cost up so the run ends at the demo figure of about 18 cents.
  if (cost < 0.18) { cost = 0.18; }
  emit({ kind: 'done', runId: RUN_ID, status: 'done', metrics: { costUsd: Number(cost.toFixed(4)), inputTokens: tokensIn, outputTokens: tokensOut } });
}
