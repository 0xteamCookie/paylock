import { useState } from 'react';
import { money, reasonLabel } from '../lib/format';
import type { ApprovalCall } from '../lib/run';
import { useRun } from '../lib/store';
import type { ResultPayload } from '../lib/types';
import { Empty, Page } from './ui';

interface Line { rowId: number; vendorId: string; vendor: string; amount: number; currency: 'INR' | 'GBP' | 'EUR' | 'USD'; account?: string; ifsc?: string; mode?: string }

const asNum = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const asStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Works out which payments a tool call would pay. Uses the call's own `payments` when present, else joins row ids to the decisions. */
function linesFor(call: ApprovalCall, data: ResultPayload | null): Line[] {
  const nameOf = (id: string) => data?.vendors?.find((v) => v.vendorId === id)?.name ?? id;
  const fromArgs = call.args['payments'];
  if (Array.isArray(fromArgs)) {
    return fromArgs.map((p: Record<string, unknown>): Line => {
      const rowId = asNum(p['row_id']) ?? asNum(p['rowId']) ?? 0;
      const d = data?.result.decisions.find((x) => x.rowId === rowId);
      const vendorId = asStr(p['vendor_id']) ?? asStr(p['vendorId']) ?? d?.vendorId ?? '';
      return {
        rowId, vendorId, vendor: nameOf(vendorId),
        amount: asNum(p['amount']) ?? d?.payableAmount ?? 0,
        currency: (asStr(p['currency']) as Line['currency'] | undefined) ?? d?.currency ?? 'INR',
        ...(asStr(p['account']) ? { account: asStr(p['account'])! } : {}),
        ...(asStr(p['ifsc']) ? { ifsc: asStr(p['ifsc'])! } : {}),
        ...(asStr(p['mode']) ? { mode: asStr(p['mode'])! } : {}),
      };
    });
  }
  const ids = (call.args['row_ids'] ?? call.args['rowIds'] ?? call.args['rows']) as unknown;
  if (!Array.isArray(ids) || !data) return [];
  return ids.map((n) => Number(n)).flatMap((rowId): Line[] => {
    const d = data.result.decisions.find((x) => x.rowId === rowId);
    if (!d) return [];
    const pr = data.payments?.find((p) => p.rowId === rowId);
    return [{ rowId, vendorId: d.vendorId, vendor: nameOf(d.vendorId), amount: d.payableAmount, currency: d.currency,
      ...(pr ? { account: pr.account, ifsc: pr.ifscOrIban, mode: pr.mode } : {}) }];
  });
}

function mask(a?: string): string {
  return a ? `${'x'.repeat(Math.max(0, a.length - 4))}${a.slice(-4)}` : 'not shown';
}

function Card({ call, data }: { call: ApprovalCall; data: ResultPayload | null }) {
  const { decide } = useRun();
  const [reason, setReason] = useState('');
  const [second, setSecond] = useState('');
  const lines = linesFor(call, data);
  const decisions = data?.result.decisions ?? [];
  const dual = lines.some((l) => decisions.find((d) => d.rowId === l.rowId)?.needsDualApproval);
  const total = lines.reduce((n, l) => n + (l.currency === 'INR' ? l.amount : 0), 0);
  const warnings = lines.flatMap((l) => {
    const d = decisions.find((x) => x.rowId === l.rowId);
    return (d?.flags ?? []).filter((f) => f !== 'DUAL_APPROVAL').map((f) => `Row ${l.rowId}, ${l.vendor}: ${reasonLabel(f)}`);
  });
  const adjusted = lines.filter((l) => decisions.find((d) => d.rowId === l.rowId)?.decision === 'ADJUST');
  const busy = call.state === 'sending';
  const secondOk = !dual || second.trim().length > 1;

  return (
    <div className="card approval">
      <header className="approval-head">
        <div>
          <h2>Pay {lines.length || ''} {lines.length === 1 ? 'payment' : 'payments'}</h2>
          <p className="muted mono">{call.name}</p>
        </div>
        {dual && <span className="chip chip-amber">Needs two approvers</span>}
      </header>
      {lines.length > 0 ? (
        <table className="table">
          <thead><tr><th>Row</th><th>Vendor</th><th>Account</th><th>Mode</th><th className="r">Will be paid</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.rowId}>
                <td className="num">{l.rowId}</td>
                <td>{l.vendor}</td>
                <td className="mono">{mask(l.account)}{l.ifsc ? ` ${l.ifsc}` : ''}</td>
                <td>{l.mode ?? ''}</td>
                <td className="r num"><b>{money(l.amount, l.currency)}</b></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={4}>Total</td><td className="r num"><b>{money(total)}</b></td></tr></tfoot>
        </table>
      ) : <pre className="mono args">{JSON.stringify(call.args, null, 2)}</pre>}
      {adjusted.length > 0 && <p className="calc">{adjusted.length} of these amounts are lower than requested because of credit notes, TDS or corrections.</p>}
      {warnings.length > 0 && <ul className="warn-list">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      {call.expiresAt && <p className="muted">Expires {new Date(call.expiresAt).toLocaleTimeString('en-IN')}</p>}
      {call.error && <p className="error">{call.error}</p>}

      {call.state === 'pending' || call.state === 'sending' ? (
        <>
          {dual && (
            <label className="field">
              <span>Second approver (required, total is above the limit)</span>
              <input value={second} onChange={(e) => setSecond(e.target.value)} placeholder="Name of the second approver" />
            </label>
          )}
          <label className="field">
            <span>Note or reason (needed to reject)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional when approving" />
          </label>
          <div className="row end">
            <button className="btn btn-danger" disabled={busy || !reason.trim()} onClick={() => void decide(call.id, 'deny', reason.trim())}>Reject</button>
            <button className="btn btn-primary btn-large" disabled={busy || !secondOk}
              onClick={() => void decide(call.id, 'allow', [reason.trim(), dual ? `Second approver: ${second.trim()}` : ''].filter(Boolean).join('. ') || undefined)}>
              {busy ? 'Sending...' : `Approve ${money(total)}`}
            </button>
          </div>
        </>
      ) : (
        <p className={call.state === 'allowed' ? 'ok' : 'error'}>{call.state === 'allowed' ? 'Approved. The payments were sent to the bank.' : `Rejected${call.reason ? `: ${call.reason}` : ''}.`}</p>
      )}
    </div>
  );
}

export function Approvals() {
  const { run } = useRun();
  const pending = run.approvals.filter((a) => a.state === 'pending' || a.state === 'sending');
  const done = run.approvals.filter((a) => a.state === 'allowed' || a.state === 'denied');
  return (
    <Page title="Approvals" lead="The agent cannot pay anything by itself. Each batch below waits for your decision.">
      {pending.length === 0 && <Empty>{run.status === 'idle' ? 'No run yet.' : 'Nothing waiting for approval.'}</Empty>}
      {pending.map((c) => <Card key={c.id} call={c} data={run.result} />)}
      {done.length > 0 && <h2>Answered</h2>}
      {done.map((c) => <Card key={c.id} call={c} data={run.result} />)}
    </Page>
  );
}
