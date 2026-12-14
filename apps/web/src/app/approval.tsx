import { useState } from 'react';
import { api } from '../lib/api';
import { useLoad } from '../lib/load';
import { money, reasonLabel } from '../lib/format';
import { railLabel } from '../lib/labels';
import { Link } from '../lib/router';
import type { ApprovalCall } from '../lib/run';
import { useSessions } from '../lib/sessions';
import type { Ccy, Payout, Settings } from '../lib/types';
import { St, TagBar } from './ui';

/** The release_payments arguments as the gate builds them (packages/mcp/src/card.ts). */
interface ReleaseCard {
  rowIds: number[];
  dualApproval: boolean;
  payments: { rowId: number; vendor: string; currency: string; amount: string; account: string }[];
  total: string;
  excluded: { count: number; rows: { rowId: number; vendor: string; reason: string }[] };
  decisionsHash: string;
}

export function asReleaseCard(args: Record<string, unknown>): ReleaseCard | null {
  const a = args as Partial<ReleaseCard>;
  return Array.isArray(a.payments) && typeof a.total === 'string' && typeof a.decisionsHash === 'string'
    ? { rowIds: a.rowIds ?? a.payments.map((p) => p.rowId), dualApproval: !!a.dualApproval, payments: a.payments, total: a.total, excluded: a.excluded ?? { count: 0, rows: [] }, decisionsHash: a.decisionsHash }
    : null;
}

/** The signed-in user, as the server sees them. Approvals are recorded under this name. */
export function useMe() {
  return useLoad(() => api.me(), []);
}

const toMinor = (s: string) => Math.round(Number(s.replace(/[^\d.-]/g, '')) * 100);
const isCcy = (c: string): c is Ccy => ['GBP', 'EUR', 'USD', 'INR'].includes(c);
const fmtAmt = (minor: number, c: string) => (isCcy(c) ? money(minor, c) : `${c} ${(minor / 100).toFixed(2)}`);

type Step = 'idle' | 'confirm' | 'reject';

function Decided({ call }: { call: ApprovalCall }) {
  return call.state === 'denied'
    ? <div className="cfm r"><b>Rejected.</b> Nothing was paid{call.reason ? `: ${call.reason}` : '.'}</div>
    : <div className="cfm g"><b>Approved.</b> The agent runs it once with these exact arguments.</div>;
}

export function ReleaseApproval({ runId, call, card, settings, payouts }: { runId: string; call: ApprovalCall; card: ReleaseCard; settings?: Settings; payouts?: Payout[] }) {
  const { decide } = useSessions();
  const me = useMe();
  const signer = me.data?.name ?? '';
  const [reason, setReason] = useState('');
  const [step, setStep] = useState<Step>('idle');
  const [open, setOpen] = useState(false);
  const n = card.payments.length;
  const busy = call.state === 'sending';

  const groups = new Map<string, { n: number; minor: number; rows: number[] }>();
  for (const p of card.payments) {
    const g = groups.get(p.currency) ?? { n: 0, minor: 0, rows: [] };
    g.n++; g.minor += toMinor(p.amount); g.rows.push(p.rowId);
    groups.set(p.currency, g);
  }
  const rail = (c: string) => (settings && isCcy(c) ? railLabel(settings.railsByCurrency[c]) : c);
  const hash = card.decisionsHash;
  const first = call.firstSigner;
  const iSignedFirst = !!first && !!me.data && first.email.toLowerCase() === me.data.email.toLowerCase();
  const canSign = !!me.data && me.data.role !== 'clerk';
  const secondTurn = !!first && !iSignedFirst;

  let foot;
  if (call.state === 'allowed') {
    foot = (
      <div className="cfm g"><b>Approved{signer ? ` by ${signer}` : ''}.</b> Payouts per rail:
        {payouts && payouts.length > 0 ? (
          <table className="rails"><tbody>
            {[...new Set(payouts.map((p) => `${p.rail}|${p.amount.currency}`))].map((key) => {
              const [r, c] = key.split('|') as [string, string];
              const ps = payouts.filter((p) => p.rail === r && p.amount.currency === c);
              const st = ps.every((p) => p.status === 'paid') ? 'paid' : ps.some((p) => p.status === 'failed') ? 'failed' : ps[0]!.status;
              return <tr key={key}><td>{railLabel(r)}<span className="cell2 num">{ps.length} {ps.length === 1 ? 'payment' : 'payments'}, {c}</span></td><td><St k={st === 'paid' ? 'ok' : st === 'failed' ? 'no' : 'aw'}>{st}</St></td><td className="num" style={{ textAlign: 'right' }}>{fmtAmt(ps.reduce((m, p) => m + p.amount.amount, 0), ps[0]!.amount.currency)}</td></tr>;
            })}
          </tbody></table>
        ) : <p className="hint">Payouts appear here once the rails confirm them.</p>}
        <div className="btns"><Link className="b" to="/app/payouts">View payouts</Link></div>
      </div>
    );
  } else if (call.state === 'denied') foot = <Decided call={call} />;
  else if (step === 'confirm' && !iSignedFirst) {
    foot = (
      <div className="cfm">
        <span className="fl">{secondTurn ? 'Signing as second approver' : 'Signing as'}</span>
        <div id={`sg-${call.id}`} className="inp" style={{ width: '100%', display: 'flex', alignItems: 'center' }}>{me.data ? <>{me.data.name}{me.data.email && <span className="dim" style={{ marginLeft: 8 }}>{me.data.email}</span>}</> : me.error ? <span className="err">Could not read who you are. {me.error}</span> : '…'}</div>
        <p style={{ marginTop: 10 }}><b>Sign as {signer || '…'}?</b> You approve {n} payments, {card.total}, bound to hash {hash.slice(0, 8)}. Any change to these rows voids this approval.</p>
        <div className="btns">
          <button className="b cb" disabled={!signer || busy} onClick={() => void decide(runId, call.id, 'allow')}>{busy ? 'Signing…' : 'Confirm and sign'}</button>
          <button className="b" disabled={busy} onClick={() => setStep('idle')}>Cancel</button>
        </div>
      </div>
    );
  } else if (step === 'reject') {
    foot = (
      <div className="cfm r">
        <b>Reject this run?</b> Nothing will be paid and the agent's release request is closed.
        <label className="fl" htmlFor={`rj-${call.id}`} style={{ marginTop: 10 }}>Reason (the agent sees this)</label>
        <input id={`rj-${call.id}`} className="inp" style={{ width: '100%' }} value={reason} placeholder="For example: supplier confirmation pending" onChange={(e) => setReason(e.target.value)} />
        <div className="btns">
          <button className="b dngs" disabled={!reason.trim() || busy} onClick={() => void decide(runId, call.id, 'deny', reason.trim())}>{busy ? 'Sending…' : 'Reject run'}</button>
          <button className="b" disabled={busy} onClick={() => setStep('idle')}>Cancel</button>
        </div>
      </div>
    );
  } else if (me.data && !canSign) {
    foot = (
      <>
        <div className="cfm"><b>Only an approver or the owner can sign.</b> Ask one of them to review this run.</div>
        <div className="btns"><button className="b dng" onClick={() => setStep('reject')}>Reject</button></div>
      </>
    );
  } else if (iSignedFirst) {
    foot = (
      <>
        <div className="cfm"><b>Waiting for a second approver.</b> You signed first. A different approver signs from their own account.</div>
        <div className="btns"><button className="b dng" onClick={() => setStep('reject')}>Reject</button></div>
      </>
    );
  } else {
    foot = (
      <div className="btns">
        <button className="b pri" onClick={() => setStep('confirm')}>{secondTurn ? `Sign as second approver (${first!.name} signed first)` : card.dualApproval ? `Sign first: approve ${n} payments` : `Approve ${n} payments`}</button>
        <button className="b dng" onClick={() => setStep('reject')}>Reject</button>
      </div>
    );
  }

  return (
    <div className="apc">
      <TagBar em="Hash-bound">Approval</TagBar>
      <div className="pb">
        <h3>Release {n} payments</h3>
        <div className="num" style={{ marginTop: 4, fontSize: 13, whiteSpace: 'normal' }}>{card.total}</div>
        <table className="rails"><tbody>
          {[...groups.entries()].map(([c, g]) => (
            <tr key={c}><td>{rail(c)}<span className="cell2">rows {g.rows.join(', ')}</span></td><td className="num">{g.n}</td><td className="num" style={{ textAlign: 'right' }}>{fmtAmt(g.minor, c)}</td></tr>
          ))}
        </tbody></table>
        <button className="lnk sm1" style={{ marginTop: 8 }} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'} the {n} payments and {card.excluded.count} held rows</button>
        {open && (
          <table className="rails"><tbody>
            {card.payments.map((p) => <tr key={p.rowId}><td>Row {p.rowId}, {p.vendor}</td><td className="num">{p.account}</td><td className="num" style={{ textAlign: 'right' }}>{p.currency} {p.amount}</td></tr>)}
            {card.excluded.rows.map((r) => <tr key={`x${r.rowId}`}><td className="dim">Row {r.rowId}, {r.vendor}</td><td colSpan={2} className="dim sm1" style={{ textAlign: 'right' }}>held: {reasonLabel(r.reason)}</td></tr>)}
          </tbody></table>
        )}
        <div className="hashb">sha256 {hash.slice(0, 12)}…{hash.slice(-4)}<br />binds vendor, amount, masked account and total</div>
        <div className="signers">
          <div><span>1. <b className="strong">{first?.name ?? (signer || 'Approver')}</b></span>{call.state === 'allowed' || first ? <St k="ok">Signed</St> : <St k="mu">Pending</St>}</div>
          {card.dualApproval && <div><span>2. <b className="strong">{call.state === 'allowed' ? (first ? 'Second approver' : signer) : 'Waiting for a second approver'}</b></span>{call.state === 'allowed' ? <St k="ok">Signed</St> : <St k="mu">Pending</St>}</div>}
        </div>
        <p className="hint">{card.dualApproval ? 'Above the approval limit, so two different approvers must sign, each from their own account.' : 'Within approval limits. One signature releases it.'} {card.excluded.count > 0 ? `${card.excluded.count} held rows are not in this release.` : 'Held rows are never in this release.'}</p>
        {call.error && <p className="err" role="alert">{call.error}</p>}
        {foot}
      </div>
    </div>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v));

/** Any other gated tool call: send_supplier_query, update_vendor_bank. */
export function ToolApproval({ runId, runName, call, nameOf, showRun }: { runId: string; runName?: string; call: ApprovalCall; nameOf(id: string): string; showRun?: boolean }) {
  const { decide } = useSessions();
  const me = useMe();
  const [step, setStep] = useState<Step>('idle');
  const [reason, setReason] = useState('');
  const a = call.args;
  const blocked = call.name === 'update_vendor_bank' && me.data?.role === 'clerk';
  const vendor = typeof a['vendorId'] === 'string' ? nameOf(a['vendorId']) : '';
  const rows = Array.isArray(a['rowIds']) ? (a['rowIds'] as number[]).join(', ') : '';
  const title = call.name === 'send_supplier_query' ? `Email ${vendor || 'the supplier'}: ${str(a['subject'])}`
    : call.name === 'update_vendor_bank' ? `Change the bank details of ${vendor || 'a vendor'}`
    : call.name;
  const ctx = call.name === 'send_supplier_query' ? `Sent to the address in the vendor master, not to an address taken from an email.${rows ? ` About row ${rows}.` : ''}`
    : call.name === 'update_vendor_bank' ? `Call-back evidence: ${str(a['callbackEvidence']) || 'none given'}`
    : '';
  const shown = Object.entries(a).filter(([k]) => !['body', 'runId'].includes(k)).map(([k, v]) => `${k}=${str(v)}`).join(' ');
  const busy = call.state === 'sending';
  const pending = call.state === 'pending' || busy;

  return (
    <div className="pn">
      <TagBar em={runName}>{call.name}</TagBar>
      <div className="pb">
        <h3 style={{ fontWeight: 500, fontSize: 17, letterSpacing: '-.01em' }}>{title}</h3>
        {ctx && <p style={{ marginTop: 6, color: '#222', maxWidth: '80ch' }}>{ctx}</p>}
        {typeof a['body'] === 'string' && <div className="mail" style={{ marginTop: 10 }}>{a['body']}</div>}
        <div className="hashb">args {shown}<br />requested by the agent, checked again by the server when it runs</div>
        {call.error && <p className="err" role="alert">{call.error}</p>}
        {!pending ? <Decided call={call} /> : step === 'idle' ? (
          <div className="btns" style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {blocked ? <span className="hint" style={{ margin: 0, alignSelf: 'center' }}>Only an approver or the owner can approve a bank detail change.</span> : <button className="b pri" onClick={() => setStep('confirm')}>Approve call</button>}
            <button className="b dng" onClick={() => setStep('reject')}>Reject</button>
            {showRun && <Link className="b" to={`/app/runs/${runId}`}>Open run</Link>}
          </div>
        ) : (
          <div className={`cfm${step === 'reject' ? ' r' : ''}`}>
            <b>{step === 'confirm' ? 'Approve this call?' : 'Reject this call?'}</b> {step === 'confirm' ? 'The agent runs it once with these exact arguments.' : 'The agent is told it was rejected and continues without it.'}
            {step === 'reject' && <input className="inp" style={{ width: '100%', marginTop: 8 }} aria-label="Reason" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />}
            <div className="btns" style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button className={`b ${step === 'confirm' ? 'cb' : 'dngs'}`} disabled={busy} onClick={() => void decide(runId, call.id, step === 'confirm' ? 'allow' : 'deny', step === 'reject' ? reason.trim() || 'Rejected by the reviewer.' : undefined)}>{busy ? 'Sending…' : step === 'confirm' ? 'Confirm approve' : 'Confirm reject'}</button>
              <button className="b" disabled={busy} onClick={() => setStep('idle')}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
