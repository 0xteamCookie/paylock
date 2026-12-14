// Mock mode (?mock=1): an in-browser stand-in for the agent API, built from samples/global-run and samples/fraud-week.
// It keeps state at module level, so a page reload starts fresh. Runs replay an agent session with the same
// RunEvent shapes the real SSE stream sends, and wait for approvals the same way.
import { CASES, fraudWeek, globalRun, isoDay, sourceRef, toDecision, toPaymentRow, type SampleCase, type SampleRow } from '../fixtures/samples';
import { NoSession } from './errors';
import { mask, moneyList } from './format';
import type {
  Api, AuditEntry, CaseEntry, CaseInspection, Ccy, InboxItem, Money, Notice, OutboxItem, Payout, ResultPayload, RunEvent,
  RunStatus, RunSummary, Settings, Vendor, VendorFlag, Workspace, WorkspacePayout, XeroStatus,
} from './types';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Deterministic 64-hex digest, standing in for the gate's sha256 of decisions.json. */
export function digest(s: string): string {
  let out = '';
  let h = 0x811c9dc5;
  for (let k = 0; k < 8; k++) {
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i) + k; h = Math.imul(h, 16777619) >>> 0; }
    out += h.toString(16).padStart(8, '0');
  }
  return out;
}

const settings: Settings = {
  defaultModel: 'haiku',
  railsByCurrency: { GBP: 'airwallex', EUR: 'airwallex', USD: 'increase', INR: 'mock' },
  countryPacks: ['IN'],
  homeCountry: 'GB',
  dualApprovalLimit: { GBP: 2500000, EUR: 2500000, USD: 3000000, INR: 100000000 },
  newVendorLimit: { GBP: 1000000, EUR: 1000000, USD: 1200000, INR: 50000000 },
  watchdogSeconds: 360,
  notify: { email: ['priya.nair@alderwick-logistics.example'], slack: false, inApp: true },
  schedule: { cron: '30 7 * * 5', source: 'accounting' },
};

const workspace: Workspace = {
  name: 'Alderwick Logistics', demo: true, homeCountry: 'GB', countryPacks: ['IN'],
  connections: [
    { kind: 'accounting', provider: 'xero', status: 'not_connected' },
    { kind: 'accounting', provider: 'qbo', status: 'not_connected' },
    { kind: 'accounting', provider: 'files', status: 'connected', detail: 'samples/global-run' },
    { kind: 'mailbox', provider: 'forward', status: 'connected', detail: 'ap-alderwick@in.paylock.example' },
    { kind: 'rail', provider: 'airwallex', status: 'connected', detail: 'GBP, EUR' },
    { kind: 'rail', provider: 'increase', status: 'connected', detail: 'USD' },
    { kind: 'rail', provider: 'mock', status: 'connected', detail: 'INR' },
    { kind: 'notify', provider: 'email', status: 'connected', detail: 'priya.nair@alderwick-logistics.example' },
    { kind: 'notify', provider: 'slack', status: 'not_connected' },
  ],
};

const xero: XeroStatus = { connected: false };
function setXero() {
  const c = workspace.connections.find((x) => x.provider === 'xero')!;
  c.status = xero.connected ? 'connected' : 'not_connected';
  if (xero.org) c.detail = xero.org; else delete c.detail;
}

interface MockRun {
  id: string; c: SampleCase; name: string; trigger: RunSummary['trigger']; model: string;
  startedAt: number; finishedAt?: number; speed: number; autoAllow: boolean;
  events: RunEvent[]; listeners: Set<(e: RunEvent) => void>; done: boolean;
  decided: Map<string, 'allow' | 'deny'>; waiters: Map<string, (d: 'allow' | 'deny') => void>; names: Map<string, string>;
  decisionsReady: boolean; released: boolean; rejected: boolean;
  payouts: Payout[]; outbox: OutboxItem[]; cost: number; tokensIn: number; tokensOut: number;
}

const runs: MockRun[] = [];
const audit: AuditEntry[] = [];
const notices: Notice[] = [];
const iso = (ms: number) => new Date(ms).toISOString();

function log(at: number, actor: string, action: string, detail: string, runId?: string) {
  audit.push({ at: iso(at), actor, action, detail, ...(runId ? { runId } : {}), hash: digest(`${at}${action}${detail}`).slice(0, 16) });
}

const payRows = (c: SampleCase) => c.rows.filter((r) => r.decision !== 'HOLD' && r.payable > 0);
const heldRows = (c: SampleCase) => c.rows.filter((r) => r.decision === 'HOLD');

function decisionsHash(c: SampleCase): string {
  return digest(JSON.stringify(c.rows.map((r) => [r.rowId, r.decision, r.payable, r.reasons])));
}

/** The gate formats every card amount with Indian grouping (packages/mcp/src/card.ts formatInr). */
function formatInr(minor: number): string {
  const whole = String(Math.floor(Math.abs(minor) / 100));
  const frac = String(Math.abs(minor) % 100).padStart(2, '0');
  const rest = whole.slice(0, -3);
  return `${minor < 0 ? '-' : ''}${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${whole.slice(-3)}.${frac}`;
}

/** release_payments arguments, shaped like packages/mcp/src/card.ts ReleaseCard. */
function releaseCard(run: MockRun) {
  const rows = payRows(run.c);
  const by = new Map<Ccy, number>();
  for (const r of rows) by.set(r.currency, (by.get(r.currency) ?? 0) + r.payable);
  const fmtPlain = (m: number, _c: Ccy) => formatInr(m);
  const dual = rows.some((r) => r.payable > settings.dualApprovalLimit[r.currency]);
  return {
    runId: run.id,
    rowIds: rows.map((r) => r.rowId),
    dualApproval: dual,
    payments: rows.map((r) => ({ rowId: r.rowId, vendor: r.vendor, currency: r.currency, amount: fmtPlain(r.payable, r.currency), account: `XXXX${r.account.slice(-4)}` })),
    total: [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([c, m]) => `${c} ${fmtPlain(m, c)}`).join(' + '),
    excluded: { count: heldRows(run.c).length, rows: heldRows(run.c).map((r) => ({ rowId: r.rowId, vendor: r.vendor, reason: r.reasons[0] ?? 'HOLD' })) },
    decisionsHash: decisionsHash(run.c),
  };
}

const QUERIES: Record<string, { vendorId: string; rowIds: number[]; subject: string; body: string }[]> = {
  'global-run': [
    { vendorId: 'V105', rowIds: [6], subject: 'Please confirm your bank details by phone',
      body: 'We received a request to pay invoice TA-2026-0381 to a new bank account. Before we change anything, please call us back on the number we hold for you, +44 113 496 0105, to confirm.' },
    { vendorId: 'V108', rowIds: [9], subject: 'Please confirm the IBAN for invoice CV-60418',
      body: 'Our payment file for invoice CV-60418 shows bank details that differ from the ones we hold. Please confirm the correct IBAN by replying from your usual address.' },
  ],
  'fraud-week': [],
};

function emit(run: MockRun, e: RunEvent) {
  run.events.push(e);
  for (const l of run.listeners) l(e);
}

async function play(run: MockRun): Promise<void> {
  const id = run.id;
  const wait = (ms: number) => (run.speed ? sleep(ms / run.speed) : Promise.resolve());
  let n = 0;
  const say = async (thread: string, text: string) => {
    for (const part of text.match(/.{1,48}(\s|$)/g) ?? [text]) {
      emit(run, { kind: 'text', runId: id, threadId: thread, delta: part });
      await wait(30);
    }
    await wait(200);
  };
  const tool = async (thread: string, name: string, args: Record<string, unknown>, out: string, ms = 650) => {
    const callId = `tc${++n}`;
    run.names.set(callId, name);
    emit(run, { kind: 'toolCall', runId: id, threadId: thread, id: callId, name, args });
    await wait(ms);
    emit(run, { kind: 'toolResult', runId: id, threadId: thread, id: callId, content: out, isError: false });
    run.cost += 0.0016; run.tokensIn += 2900; run.tokensOut += 230;
    if (name === 'propose_decisions') onDecisions(run);
  };
  const gated = async (name: string, args: Record<string, unknown>) => {
    const callId = `tc${++n}`;
    run.names.set(callId, name);
    emit(run, { kind: 'toolCall', runId: id, threadId: 'main', id: callId, name, args });
    emit(run, { kind: 'approval', runId: id, threadId: 'main', toolCallId: callId, name, args });
    if (run.autoAllow) decide(run, callId, 'allow', 'Signed by Priya Nair.', run.startedAt + 3600000);
    const d = run.decided.get(callId) ?? await new Promise<'allow' | 'deny'>((resolve) => run.waiters.set(callId, resolve));
    await wait(500);
    const ok = d === 'allow';
    emit(run, { kind: 'toolResult', runId: id, threadId: 'main', id: callId, isError: !ok, content: ok ? resultText(run, name, args) : 'Denied by the approver.' });
    return ok;
  };

  emit(run, { kind: 'runStart', runId: id, sessionId: `mock-${id}`, sessionUrl: '', model: `tfgateway/${run.model}` });
  emit(run, { kind: 'status', runId: id, status: 'running' });
  await wait(300);
  await say('main', 'I will load the run, run the code checks, then read every email and document that touches a payment.');
  let sub = 0;
  for (const [, , name, out, kind] of run.c.session) {
    if (name === 'send_supplier_query' || name === 'release_payments') continue;
    if (kind === 'sa') {
      const thread = `sub-${++sub}`;
      emit(run, { kind: 'subagent', runId: id, threadId: thread, title: name.replace(/^subagent:\s*/, ''), phase: 'start' });
      const m = /^([a-z_]+)[:\s]\s*(.*)$/.exec(out);
      await tool(thread, m?.[1] ?? 'read_document', {}, m?.[2] ?? out, 900);
      await say(thread, 'Reported back to the main agent.');
      emit(run, { kind: 'subagent', runId: id, threadId: thread, title: '', phase: 'done', status: 'done' });
      continue;
    }
    if (name === 'propose_decisions') await say('main', 'Proposing decisions. The gate re-checks them in code; it can only make them stricter.');
    await tool('main', name, {}, out);
  }
  const queries = QUERIES[run.c.id] ?? [];
  await say('main', queries.length
    ? `Asking ${queries.length} suppliers to confirm their bank details, and asking you to sign the release of ${payRows(run.c).length} payments.`
    : `Asking you to sign the release of ${payRows(run.c).length} payments.`);
  const results = await Promise.all([
    ...queries.map((q) => gated('send_supplier_query', { runId: id, ...q })),
    gated('release_payments', releaseCard(run)),
  ]);
  const released = results[results.length - 1]!;
  await say('main', released ? 'Payouts are queued. Held rows stay held, and the vendors are asked to confirm.' : 'The release was rejected. Nothing was paid.');
  run.done = true;
  run.finishedAt = run.speed ? Date.now() : run.startedAt + 46000;
  emit(run, { kind: 'done', runId: id, status: 'done', metrics: { costUsd: Number((run.cost + 0.008).toFixed(4)), inputTokens: run.tokensIn, outputTokens: run.tokensOut } });
}

function resultText(run: MockRun, name: string, args: Record<string, unknown>): string {
  if (name === 'release_payments') return `${payRows(run.c).length} payments queued on ${new Set(payRows(run.c).map((r) => settings.railsByCurrency[r.currency])).size} rails.`;
  return `Query sent to the address in the vendor master for ${String(args['vendorId'])}.`;
}

function onDecisions(run: MockRun) {
  run.decisionsReady = true;
  const at = run.speed ? Date.now() : run.startedAt + 31000;
  const held = heldRows(run.c).length;
  log(at, 'agent', 'Proposed decisions', `${run.name}: ${payRows(run.c).filter((r) => r.decision === 'RELEASE').length} release, ${run.c.rows.filter((r) => r.decision === 'ADJUST').length} adjust, ${held} hold`, run.id);
  if (!run.autoAllow) {
    notices.unshift({
      id: `n-${run.id}`, at: iso(at), kind: 'run_ready', runId: run.id, read: false, channels: ['in_app', 'email'],
      title: `${run.name}: ${run.c.rows.length} payments, ${held} held`,
      body: `${payRows(run.c).length} payments are ready to sign (${moneyList(payRows(run.c).map((r) => ({ amount: r.payable, currency: r.currency })))}). ${held} are held with reasons.`,
    });
  }
}

function decide(run: MockRun, callId: string, d: 'allow' | 'deny', reason?: string, at = Date.now()) {
  run.decided.set(callId, d);
  const name = run.names.get(callId) ?? 'tool call';
  const now = at;
  log(now, 'approver', d === 'allow' ? `Approved ${name}` : `Rejected ${name}`, `${run.name}${reason ? `. ${reason}` : ''}`, run.id);
  if (name === 'release_payments') {
    if (d === 'allow') release(run, now, run.autoAllow ? 'paid' : 'queued');
    else run.rejected = true;
  }
  run.waiters.get(callId)?.(d);
  run.waiters.delete(callId);
}

function release(run: MockRun, at: number, status: Payout['status']) {
  run.released = true;
  const refs: Record<string, string> = { airwallex: 'awx-p-', increase: 'ach-transfer-', wise: 'wise-tr-', mock: 'MOCK-' };
  run.payouts = payRows(run.c).map((r) => {
    const rail = settings.railsByCurrency[r.currency];
    return {
      rowId: r.rowId, vendorId: r.vendorId, vendorName: r.vendor, rail, reference: `${refs[rail] ?? ''}${digest(run.id + r.rowId).slice(0, 8)}`,
      amount: { amount: r.payable, currency: r.currency }, status, providerId: digest(`p${run.id}${r.rowId}`).slice(0, 12), updatedAt: iso(at),
    };
  });
  log(at + 1000, 'code', 'Queued payouts', `${run.name}: ${run.payouts.length} payments on ${new Set(run.payouts.map((p) => p.rail)).size} rails`, run.id);
  run.outbox = (QUERIES[run.c.id] ?? []).map((q, i) => {
    const v = run.c.vendors.find((x) => x.id === q.vendorId)!;
    return { id: `m${i}`, kind: 'supplier_query', to: `accounts@${v.domain}`, subject: q.subject, body: q.body, vendorId: q.vendorId, rowId: q.rowIds[0]!, sentAt: iso(at) };
  });
  if (status === 'queued') {
    setTimeout(() => { for (const p of run.payouts) { p.status = 'sent'; p.updatedAt = iso(Date.now()); } }, 4000);
  }
}

function newRun(c: SampleCase, o: { name: string; trigger: RunSummary['trigger']; model: string; startedAt: number; speed: number; autoAllow: boolean }, id?: string): MockRun {
  const run: MockRun = {
    id: id ?? `${c.id}-${o.startedAt.toString(36)}`, c, ...o, events: [], listeners: new Set(), done: false,
    decided: new Map(), waiters: new Map(), names: new Map(), decisionsReady: false, released: false, rejected: false,
    payouts: [], outbox: [], cost: 0, tokensIn: 0, tokensOut: 0,
  };
  runs.unshift(run);
  log(o.startedAt, 'code', 'Started run', `${o.name}, ${o.trigger === 'schedule' ? 'on payment day' : o.trigger}, model ${o.model}`, run.id);
  log(o.startedAt + 2000, 'code', 'Ran checks', `${c.rows.length} payments, 27 checks`, run.id);
  void play(run);
  return run;
}

let seeded: Promise<void> | null = null;
function ready(): Promise<void> {
  if (!seeded) {
    seeded = (async () => {
      const fw = newRun(fraudWeek, { name: fraudWeek.name, trigger: 'schedule', model: 'haiku', startedAt: Date.parse('2026-08-03T07:30:00Z'), speed: 0, autoAllow: true }, 'run-fraud-week-0803');
      log(Date.parse('2026-08-02T14:05:00Z'), 'inbox', 'Flagged vendor', 'Gujarat Polymers Ltd: bank-change email from gujaratp0lymers.com, not the domain on file');
      log(Date.parse('2026-12-10T16:42:00Z'), 'inbox', 'Flagged vendor', 'Tallis Analytics Ltd: bank-change email from tallis-analytics.example, not the domain on file');
      notices.push({
        id: 'n-tallis', at: '2026-12-10T16:42:30Z', kind: 'vendor_flagged', vendorId: 'V105', read: false, channels: ['in_app', 'email'],
        title: 'Tallis Analytics Ltd flagged',
        body: 'A bank-change email came from tallis-analytics.example, not the domain on file. Payments to this vendor are held until the change is confirmed by phone.',
      });
      newRun(globalRun, { name: globalRun.name, trigger: 'connector', model: 'haiku', startedAt: Date.now() - 18 * 60000, speed: 0, autoAllow: false }, 'run-global-run-1219');
      await sleep(30);
      fw.finishedAt = fw.startedAt + 44000;
      notices.sort((a, b) => b.at.localeCompare(a.at));
    })();
  }
  return seeded;
}

const latency = async () => { await ready(); await sleep(60); };

function status(run: MockRun): RunStatus {
  if (run.rejected) return 'rejected';
  if (run.released) return 'approved';
  if (run.waiters.size > 0) return 'awaiting_approval';
  return 'running';
}

function summary(run: MockRun): RunSummary {
  const rows = run.c.rows;
  const m = (r: SampleRow): Money => ({ amount: r.amount, currency: r.currency });
  const counts = run.decisionsReady
    ? { release: rows.filter((r) => r.decision === 'RELEASE').length, adjust: rows.filter((r) => r.decision === 'ADJUST').length, hold: rows.filter((r) => r.decision === 'HOLD').length }
    : { release: 0, adjust: 0, hold: 0 };
  const fin = run.finishedAt;
  return {
    id: run.id, name: run.name, status: status(run), trigger: run.trigger, startedAt: iso(run.startedAt), ...(fin ? { finishedAt: iso(fin) } : {}),
    payments: rows.length, counts, totals: rows.map(m), held: run.decisionsReady ? heldRows(run.c).map(m) : [],
    model: run.model, ...(run.decisionsReady ? { costUsd: Number((run.cost + (run.done ? 0.008 : 0)).toFixed(3)) } : {}),
    ...(run.decisionsReady ? { durationMs: (fin ?? (run.speed ? Date.now() : run.startedAt + 41000)) - run.startedAt } : {}),
    source: run.c.dir,
  };
}

function byId(id: string): MockRun | undefined {
  return runs.find((r) => r.id === id);
}

function result(run: MockRun): ResultPayload {
  const c = run.c;
  const decisions = c.rows.map((r) => {
    const d = toDecision(r);
    const mail = r.email ? c.emails.find((e) => e.file === r.email) : undefined;
    if (mail && d.hits[0]) d.hits[0].sources = [...d.hits[0].sources.filter((s) => s.file !== mail.file), ...mail.marks.map((q) => ({ ...sourceRef(mail.file), quote: q }))];
    return d;
  });
  const sum = (k: 'RELEASE' | 'ADJUST' | 'HOLD', f: (r: SampleRow) => number) => c.rows.filter((r) => r.decision === k).reduce((n, r) => n + f(r), 0);
  return {
    stage: 'final', finalisedBy: 'agent',
    result: {
      caseDir: c.dir, runDate: c.runDate, decisions, runFlags: [], reconciliations: [],
      totals: { release: sum('RELEASE', (r) => r.payable), adjust: sum('ADJUST', (r) => r.payable), hold: sum('HOLD', (r) => r.amount), savedByAdjust: sum('ADJUST', (r) => r.amount - r.payable) },
    },
    overrides: [], rejectedFindings: [],
    payouts: run.payouts.map((p) => {
      const r = c.rows.find((x) => x.rowId === p.rowId)!;
      return { rowId: p.rowId, vendorId: p.vendorId, amount: p.amount.amount, currency: p.amount.currency, status: p.status === 'failed' ? 'failed' : p.status === 'queued' ? 'pending' : 'processed', reference: p.reference, account: r.account, ifsc: r.code, at: p.updatedAt };
    }),
    outbox: run.outbox,
    payments: c.rows.map(toPaymentRow),
    vendors: c.vendors.map((v) => ({ vendorId: v.id, name: v.name })),
  };
}

function country(code: string, account: string): string {
  if (/^[A-Z]{2}\d\d/.test(code)) return code.slice(0, 2);
  if (/^\d{9}$/.test(code) && /^\d+$/.test(account)) return 'US';
  return 'IN';
}
const CCY_OF: Record<string, Ccy> = { GB: 'GBP', DE: 'EUR', FR: 'EUR', NL: 'EUR', ES: 'EUR', US: 'USD', IN: 'INR' };

function vendors(): Vendor[] {
  const out: Vendor[] = [];
  for (const c of [globalRun, fraudWeek]) {
    const runDay = Date.parse(c.runDate);
    for (const v of c.vendors) {
      const created = isoDay(v.createdOn);
      const verified = isoDay(v.verifiedOn);
      const flags: VendorFlag[] = [];
      for (const e of c.emails.filter((x) => x.vendorId === v.id && x.signals.includes('BANK_CHANGE_LANGUAGE'))) {
        const dom = /@([^>\s]+)/.exec(e.from)?.[1] ?? '';
        flags.push({ code: 'BANK_CHANGE_REQUESTED', since: e.date, source: e.file, detail: `An email on ${e.date.slice(0, 10)} asked to pay a new account. Not confirmed by phone.` });
        if (e.signals.includes('LOOKALIKE_DOMAIN')) flags.push({ code: 'LOOKALIKE_SENDER', since: e.date, source: e.file, detail: `Sent from ${dom}; the domain on file is ${v.domain}.` });
      }
      if (created && (runDay - Date.parse(created)) / 864e5 <= 30) flags.push({ code: 'NEW_VENDOR', since: created, source: 'vendors.csv', detail: `Created ${v.createdOn}, within 30 days of the run.` });
      if (!verified) flags.push({ code: 'BANK_UNVERIFIED', since: created ?? c.runDate, source: 'vendors.csv', detail: 'No bank verification date in the vendor master.' });
      const shared = c.vendors.filter((o) => o !== v && o.account === v.account);
      if (shared.length) flags.push({ code: 'SHARED_ACCOUNT', since: c.runDate, source: 'vendors.csv', detail: `Account ${mask(v.account)} is also used by ${shared.map((o) => o.name).join(', ')}.` });
      const ctry = v.id === 'V008' || v.id === 'V009' ? 'GB' : country(v.code, v.account);
      const paid = runs.filter((r) => r.released && r.c === c).flatMap((r) => r.payouts.filter((p) => p.vendorId === v.id).map((p) => p.updatedAt)).sort().pop();
      out.push({
        id: v.id, name: v.name, country: ctry, currency: CCY_OF[ctry] ?? 'INR', email: `accounts@${v.domain}`, bankMasked: `•••• ${v.account.slice(-4)}`,
        ...(verified ? { bankVerifiedOn: verified } : {}), ...(created ? { createdOn: created } : {}), flags, ...(paid ? { lastPaid: paid } : {}),
      });
    }
  }
  return out;
}

function inbox(): InboxItem[] {
  return [globalRun, fraudWeek].flatMap((c) => c.emails.map((e): InboxItem => ({
    id: `${c.id}:${e.file}`, receivedAt: e.date, from: e.from, ...(e.replyTo ? { replyTo: e.replyTo } : {}), subject: e.subject, vendorId: e.vendorId,
    signals: e.signals, action: e.signals.includes('BANK_CHANGE_LANGUAGE') ? 'vendor_flagged' : 'none', excerpt: e.body.slice(0, 1400),
  }))).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

const CASE_LIST: CaseEntry[] = [
  { id: 'global-run', path: 'samples/global-run', kind: 'sample' },
  { id: 'fraud-week', path: 'samples/fraud-week', kind: 'sample' },
];

function inspection(c: SampleCase): CaseInspection {
  return {
    dir: c.dir,
    counts: { payments: c.rows.length, vendors: c.vendors.length, ledger: c.id === 'global-run' ? 39 : 29, inbox: c.emails.length, documents: c.id === 'global-run' ? 0 : 3 },
    mappingNotes: [], inputProblems: [],
    documents: c.id === 'global-run' ? [] : ['invoices/joshi-commission-JCA2627083.pdf', 'invoices/kaveri-electricals-KE00138.jpg', 'invoices/kulkarni-legal-BILL473.pdf'],
    payments: c.rows.map((r) => ({ rowId: r.rowId, vendorId: r.vendorId, invoiceRefs: [r.invoice], amount: r.amount, currency: r.currency, mode: r.mode })),
    vendors: c.vendors.map((v) => ({ vendorId: v.id, name: v.name, status: 'active' })),
  };
}

const caseFor = (dir: string): SampleCase => (dir.includes('fraud-week') ? fraudWeek : CASES['global-run']);
const dayName = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export const mockApi: Api = {
  async listCases() { await latency(); return CASE_LIST; },
  async inspectCase(dir) { await latency(); return inspection(caseFor(dir)); },
  async listModels() {
    await latency();
    return { default: settings.defaultModel, models: [{ name: 'haiku', id: 'tfy-managed/claude-haiku-5-5' }, { name: 'sonnet', id: 'tfy-managed/claude-sonnet-5' }, { name: 'opus', id: 'tfy-managed/claude-opus-5-5' }] };
  },
  async startRun({ caseDir, model, name, trigger }) {
    await latency();
    const now = Date.now();
    const run = newRun(caseFor(caseDir), { name: name?.trim() || `Supplier run · ${dayName(now)}`, trigger: trigger ?? 'manual', model: model || settings.defaultModel, startedAt: now, speed: 1, autoAllow: false });
    return { runId: run.id, sessionId: `mock-${run.id}`, model: `tfgateway/${run.model}` };
  },
  async openEvents(runId, onEvent, signal) {
    await ready();
    const run = byId(runId);
    if (!run) throw new NoSession('No live session for this run.');
    for (const e of [...run.events]) onEvent(e);
    if (run.done) return;
    await new Promise<void>((resolve) => {
      const l = (e: RunEvent) => { onEvent(e); if (e.kind === 'done') stop(); };
      const stop = () => { run.listeners.delete(l); resolve(); };
      run.listeners.add(l);
      signal.addEventListener('abort', stop, { once: true });
    });
  },
  async approve(runId, toolCallId, decision, reason) {
    await latency();
    const run = byId(runId);
    if (!run || !run.waiters.has(toolCallId)) throw new Error('404 Not Found: No approval is waiting for that tool call.');
    decide(run, toolCallId, decision, reason);
  },
  async getResult(runId) {
    await latency();
    const run = byId(runId);
    return run?.decisionsReady ? result(run) : null;
  },
  fileUrl() { return '#'; },

  async getWorkspace() { await latency(); return structuredClone(workspace); },
  async listRuns(st) { await latency(); return runs.map(summary).filter((r) => !st || r.status === st); },
  async runPayouts(runId) { await latency(); return structuredClone(byId(runId)?.payouts ?? []); },
  async listPayouts() {
    await latency();
    return runs.flatMap((r) => r.payouts.map((p): WorkspacePayout => ({ ...structuredClone(p), runId: r.id }))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async listAudit(q = {}) {
    await latency();
    return [...audit].sort((a, b) => b.at.localeCompare(a.at)).filter((a) => (!q.runId || a.runId === q.runId) && (!q.actor || a.actor === q.actor));
  },
  async listVendors() { await latency(); return vendors(); },
  async listInbox() { await latency(); return inbox(); },
  async listNotifications() { await latency(); return structuredClone(notices); },
  async readNotification(id) { await latency(); const n = notices.find((x) => x.id === id); if (n) n.read = true; },
  async getSettings() { await latency(); return structuredClone(settings); },
  async putSettings(patch) {
    await latency();
    Object.assign(settings, structuredClone(patch));
    log(Date.now(), 'user', 'Changed settings', Object.keys(patch).join(', '));
    return structuredClone(settings);
  },

  async xeroStatus() { await latency(); return { ...xero }; },
  async xeroSync() {
    await latency(); await sleep(500);
    if (!xero.connected) throw new Error('409 Conflict: Xero is not connected.');
    xero.lastSync = new Date().toISOString();
    log(Date.now(), 'code', 'Synced bills', `Xero ${xero.org}: ${globalRun.rows.length} bills ready to pay, ${globalRun.vendors.length} vendors`);
    return { caseDir: globalRun.dir, bills: globalRun.rows.length, vendors: globalRun.vendors.length };
  },
  async xeroDisconnect() { await latency(); xero.connected = false; delete xero.org; delete xero.tenantId; delete xero.lastSync; setXero(); },
  connectUrl(provider) { return `#mock-connect-${provider}`; },
};

/** Mock-only: the Connect button flips the connection on, as the OAuth round trip would. */
export function mockConnect(provider: string): void {
  if (provider !== 'xero') return;
  xero.connected = true; xero.org = 'Alderwick Logistics (Demo Company UK)'; xero.tenantId = 'demo-tenant';
  setXero();
  log(Date.now(), 'user', 'Connected accounting', 'Xero, Alderwick Logistics (Demo Company UK)');
}
