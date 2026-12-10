import type { SessionEvent } from '../lib/types';
import { decisions, payments } from './result';

/** Mock event script. Event type names follow the TrueForge session stream; see the report for the fields assumed. */
export type Emit = (e: SessionEvent) => void;
export type Wait = (ms: number) => Promise<void>;
export type WaitApproval = (toolCallId: string) => Promise<'allow' | 'deny'>;

let cost = 0;
let tokensIn = 0;
let tokensOut = 0;

export async function runScript(emit: Emit, wait: Wait, waitApproval: WaitApproval): Promise<void> {
  cost = 0; tokensIn = 0; tokensOut = 0;
  let n = 0;
  const bump = (c: number, i: number, o: number) => { cost += c; tokensIn += i; tokensOut += o; };
  const update = () => emit({ type: 'turn.update', metrics: { total_cost_in_usd: Number(cost.toFixed(4)), input_tokens: tokensIn, output_tokens: tokensOut } });
  const say = async (thread: string, text: string, ms = 300) => {
    for (const part of text.match(/.{1,40}(\s|$)/g) ?? [text]) {
      emit({ type: 'model.message.delta', thread_id: thread, delta: part });
      await wait(40);
    }
    await wait(ms);
  };
  const tool = async (thread: string, name: string, args: Record<string, unknown>, summary: string, ms = 600, c = 0.002) => {
    const id = `tc${++n}`;
    emit({ type: 'tool.call.created', thread_id: thread, tool_call_id: id, name, arguments: args });
    await wait(ms);
    emit({ type: 'tool.call.done', thread_id: thread, tool_call_id: id, name, summary });
    bump(c, 1800, 120);
    update();
    return id;
  };

  emit({ type: 'turn.created', turn_id: 'turn-1' });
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
    emit({ type: 'thread.created', thread_id: id, parent_thread_id: 'main', name });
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
    emit({ type: 'thread.done', thread_id: id });
    bump(0.012, 5200, 380);
    update();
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
  emit({ type: 'tool.call.created', thread_id: 'main', tool_call_id: idA, name: 'release_payments', arguments: args(batchA) });
  emit({ type: 'tool.approval_required', thread_id: 'main', expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    tool_calls: [{ id: idA, name: 'release_payments', arguments: args(batchA) }] });
  const a = await waitApproval(idA);
  emit({ type: 'tool.call.done', thread_id: 'main', tool_call_id: idA, name: 'release_payments',
    summary: a === 'allow' ? '6 payments sent to the mock bank' : 'Rejected by the approver' });
  bump(0.004, 1500, 90); update();

  await say('main', a === 'allow' ? 'Done. One more payment is above the dual-approval limit.' : 'Understood, nothing from that batch was paid. One more payment needs a second approver.');
  const idB = `tc${++n}`;
  emit({ type: 'tool.call.created', thread_id: 'main', tool_call_id: idB, name: 'release_payments', arguments: args(batchB) });
  emit({ type: 'tool.approval_required', thread_id: 'main', expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    tool_calls: [{ id: idB, name: 'release_payments', arguments: args(batchB) }] });
  const b = await waitApproval(idB);
  emit({ type: 'tool.call.done', thread_id: 'main', tool_call_id: idB, name: 'release_payments',
    summary: b === 'allow' ? '1 payment sent to the mock bank' : 'Rejected by the approver' });
  bump(0.003, 1500, 90); update();

  await say('main', 'The run is finished. Held rows are listed in the Decisions screen with the evidence.');
  // Top the cost up so the run ends at the demo figure of about 18 cents.
  if (cost < 0.18) { cost = 0.18; }
  emit({ type: 'turn.done', metrics: { total_cost_in_usd: Number(cost.toFixed(4)), input_tokens: tokensIn, output_tokens: tokensOut } });
}
