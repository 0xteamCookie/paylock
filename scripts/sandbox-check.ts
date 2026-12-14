// Opt-in live probe of the Cashfree and Wise sandboxes: `npm run sandbox:check`.
// Prints PASS/FAIL per call with HTTP status and error code only; never a key, token, header or body.
// Refuses to run against production hosts. Creates sandbox-only test objects (beneficiary, transfers).
import { CashfreeBank, errorReason } from '../packages/mcp/src/bank/cashfree.js';
import { WiseBank } from '../packages/mcp/src/bank/wise.js';
import { MockBank } from '../packages/mcp/src/bank/mock.js';
import { DatabaseSync } from 'node:sqlite';
import type { BankPayRow } from '../packages/mcp/src/bank/types.js';

const rows: string[] = [];
function line(ok: boolean, name: string, status: number | string, detail = ''): void {
  rows.push(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(44)} ${String(status).padEnd(6)} ${detail}`.trimEnd());
}
const code = (j: any): string => (typeof j?.code === 'string' ? j.code : Array.isArray(j?.errors) && j.errors[0]?.code ? String(j.errors[0].code) : typeof j?.error === 'string' ? j.error : '');

async function guard(name: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); } catch (e) { line(false, name, 'ERR', (e as Error).name); }
}

const stamp = Date.now().toString(36);
const cfBase = process.env.CASHFREE_BASE_URL ?? 'https://sandbox.cashfree.com';
const wiseBase = process.env.WISE_BASE_URL ?? 'https://api.wise-sandbox.com';
if (/api\.cashfree\.com|api\.wise\.com/.test(cfBase + wiseBase)) {
  console.error('Refusing to run: a production host is configured.');
  process.exit(2);
}

const payRow = (rowId: number, account: string, ifsc: string): BankPayRow => ({
  rowId, vendorId: 'VCHK', beneficiaryName: 'John Doe', account, ifscOrIban: ifsc, mode: 'IMPS', currency: 'INR', amount: 150, reference: `chk_${stamp}_${rowId}`,
});

async function cashfree(): Promise<void> {
  const cf = new CashfreeBank(undefined, undefined, cfBase);
  if (!cf.configured) { line(false, 'cashfree: keys set', '-', 'CASHFREE_CLIENT_ID / SECRET missing'); return; }
  await guard('cashfree: payouts balance', async () => {
    const r = await cf.call('GET', '/payout/balance');
    line(r.status === 200, 'cashfree: payouts balance GET /payout/balance', r.status, code(r.json));
  });
  await guard('cashfree: beneficiary lookup', async () => {
    const r = await cf.call('GET', '/payout/beneficiary?bank_account_number=00011020001772&bank_ifsc=HDFC0000001');
    line(r.status === 200 || r.status === 404, 'cashfree: beneficiary get by account', r.status, code(r.json));
  });
  await guard('cashfree: beneficiary ensure', async () => {
    const b = await cf.ensureBeneficiary({ vendorId: 'VCHK', account: '00011020001772', ifscOrIban: 'HDFC0000001', beneficiaryName: 'John Doe' });
    line('id' in b, 'cashfree: beneficiary create-or-get (adapter)', 'id' in b ? 'ok' : '-', 'reason' in b ? b.reason.slice(0, 60) : '');
  });
  await guard('cashfree: transfer + status', async () => {
    const [p] = await cf.pay([payRow(1, '026291800001191', 'YESB0000262')]);
    line(!!p && p.status !== 'FAILED', 'cashfree: standard transfer v2 (adapter pay)', p?.status ?? '-', p?.reason?.slice(0, 60) ?? '');
    const s = await cf.status(p?.payoutId ?? '');
    line(!!p?.payoutId && !s.reason?.startsWith('HTTP'), 'cashfree: transfer status', s.status, s.reason?.slice(0, 60) ?? '');
  });
  await guard('cashfree: bank account verification', async () => {
    const r = await cf.call('POST', '/verification/bank-account/sync', { bank_account: '026291800001191', ifsc: 'YESB0000262', name: 'John Doe' });
    line(r.status === 200, 'cashfree: bank verification (sync, name match)', r.status, r.status === 200 ? `score ${String(r.json?.name_match_score ?? '')}` : errorReason(r));
  });
}

async function wise(): Promise<void> {
  const mock = new MockBank(new DatabaseSync(':memory:'));
  const w = new WiseBank(mock, undefined, wiseBase);
  if (!w.configured) { line(false, 'wise: token set', '-', 'WISE_SANDBOX_TOKEN missing'); return; }
  let pid = 0;
  await guard('wise: profiles', async () => {
    const r = await w.call('GET', '/v2/profiles');
    line(r.status === 200, 'wise: GET /v2/profiles', r.status, Array.isArray(r.json) ? `${r.json.length} profiles` : code(r.json));
    pid = await w.resolveProfile();
  });
  if (!pid) return;
  const amount = 10.5;
  let quote = '';
  await guard('wise: quote', async () => {
    const r = await w.call('POST', `/v3/profiles/${pid}/quotes`, { sourceCurrency: 'GBP', targetCurrency: 'GBP', targetAmount: amount, payOut: 'BANK_TRANSFER' });
    quote = r.json?.id ?? '';
    line(r.status === 200 && !!quote, 'wise: quote GBP->GBP', r.status, code(r.json));
  });
  let acct = 0;
  await guard('wise: recipient', async () => {
    const r = await w.call('POST', '/v1/accounts', { profile: pid, accountHolderName: 'Test Recipient', currency: 'GBP', type: 'sort_code', details: { legalType: 'PRIVATE', sortCode: '231470', accountNumber: '28821822' } });
    acct = r.json?.id ?? 0;
    line(r.status === 200 && !!acct, 'wise: recipient (UK sort code)', r.status, code(r.json));
  });
  await guard('wise: transfer + funding', async () => {
    if (!quote || !acct) { line(false, 'wise: transfer', '-', 'skipped, no quote or recipient'); return; }
    const t = await w.call('POST', '/v1/transfers', { targetAccount: acct, quoteUuid: quote, customerTransactionId: crypto.randomUUID(), details: { reference: 'Paylock check' } });
    line(t.status === 200 && !!t.json?.id, 'wise: transfer create', t.status, code(t.json));
    const f = await w.call('POST', `/v3/profiles/${pid}/transfers/${t.json?.id}/payments`, { type: 'BALANCE' });
    line(f.status >= 200 && f.status < 300, 'wise: fund from balance (403 = PSD2, simulate)', f.status, code(f.json));
  });
  await guard('wise: adapter end to end', async () => {
    const [p] = await w.pay([{ rowId: 1, vendorId: 'VCHK', beneficiaryName: 'Test Recipient', account: '28821822', ifscOrIban: '23-14-70', mode: 'FPS' as never, currency: 'GBP', amount: 1050, reference: `chk_${stamp}_w1` }]);
    line(p?.status === 'SUCCESS', 'wise: adapter pay -> outgoing_payment_sent', p?.status ?? '-', p?.reason?.slice(0, 60) ?? '');
    if (p?.payoutId) { const s = await w.status(p.payoutId); line(s.status === 'SUCCESS', 'wise: adapter status', s.status); }
  });
}

await cashfree();
await wise();
console.log(rows.join('\n'));
const failed = rows.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${rows.length - failed} PASS, ${failed} FAIL (statuses and error codes only)`);
