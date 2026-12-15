import { createRef, useState, type ReactNode } from 'react';
import { Badge, Banner, Button, Dialog, Field, Input, confirm as ask, toast } from '../components';
import { api } from '../lib/api';
import { useLoad } from '../lib/load';
import { money, moneyList, reasonLabel } from '../lib/format';
import { railLabel } from '../lib/labels';
import { Link } from '../lib/router';
import type { ApprovalCall } from '../lib/run';
import { useSessions } from '../lib/sessions';
import type { Ccy, CurrentUser, Money, Payout, Settings, Signer } from '../lib/types';
import { St, TagBar } from './ui';
import './approval.css';

/** The release_payments arguments as the gate builds them (packages/mcp/src/card.ts). */
export interface ReleaseCard {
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
const sameUser = (a: Signer | undefined, me: CurrentUser | undefined) => !!a && !!me && a.email.toLowerCase() === me.email.toLowerCase();
const shortHash = (h: string) => `${h.slice(0, 12)}…${h.slice(-4)}`;

export const TOOL_LABEL: Record<string, string> = {
  release_payments: 'Release payments',
  send_supplier_query: 'Supplier query',
  update_vendor_bank: 'Bank update',
};
export const toolLabel = (t: string) => TOOL_LABEL[t] ?? t;

/** Signs one gated call and reports the result as a toast. Returns the error text, or null on success. */
export function useSign() {
  const { decide } = useSessions();
  return async (runId: string, toolCallId: string, done: string): Promise<string | null> => {
    const r = await decide(runId, toolCallId, 'allow');
    if (!r.ok) { toast.error(r.error); return r.error; }
    if (r.awaitingSecond) toast.info('Signed. Waiting for a second approver.');
    else toast.success(done);
    return null;
  };
}

/** Danger confirm with an optional reason. Resolves true once the rejection went through. */
export function useReject() {
  const { decide } = useSessions();
  return (o: { runId: string; toolCallId: string; title: string; effect: string; done: string }): Promise<boolean> => {
    const reason = createRef<HTMLInputElement>();
    return ask({
      title: o.title,
      tone: 'danger',
      confirmLabel: 'Reject',
      body: (
        <>
          <p>{o.effect}</p>
          <div className="ap-sec"><Field label="Reason (optional)" hint="The agent sees this."><Input ref={reason} autoComplete="off" placeholder="For example: supplier confirmation pending" /></Field></div>
        </>
      ),
      action: async () => {
        const text = reason.current?.value.trim();
        const r = await decide(o.runId, o.toolCallId, 'deny', text || undefined);
        if (!r.ok) throw new Error(r.error);
        toast.success(o.done);
      },
    });
  };
}

function SignerLine({ me }: { me: CurrentUser | undefined }) {
  return (
    <div className="ap-sec">
      <h3 className="ap-h">Signing as</h3>
      <div className="ap-signing">
        {me ? <><b className="strong">{me.name}</b><span className="dim">{me.email}</span></> : <span className="dim">Reading who you are…</span>}
      </div>
    </div>
  );
}

export interface ReleaseSummary {
  totals: Money[];
  held: Money[];
  hash: string;
  dual: boolean;
  firstSigner?: Signer | undefined;
  card?: ReleaseCard | null | undefined;
}

/** Sign-off for release_payments: the exact summary the hash binds, who signs, and the dual-approval state. */
export function SignReleaseDialog({ open, onClose, runId, toolCallId, summary, me, rail }: {
  open: boolean; onClose(): void; runId: string; toolCallId: string; summary: ReleaseSummary; me: CurrentUser | undefined; rail?: (c: string) => string;
}) {
  const sign = useSign();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { card, hash, dual, firstSigner } = summary;
  const iSignedFirst = sameUser(firstSigner, me);
  const secondTurn = !!firstSigner && !iSignedFirst;
  const canSign = !!me && me.role !== 'clerk';
  const n = card?.payments.length;

  const groups = new Map<string, { n: number; minor: number }>();
  if (card) {
    for (const p of card.payments) {
      const g = groups.get(p.currency) ?? { n: 0, minor: 0 };
      g.n++; g.minor += toMinor(p.amount);
      groups.set(p.currency, g);
    }
  } else {
    for (const t of summary.totals) groups.set(t.currency, { n: 0, minor: t.amount });
  }

  const go = async () => {
    setBusy(true); setError(null);
    const err = await sign(runId, toolCallId, n === undefined ? 'Approved. The payments are queued.' : `Signed. ${n} ${n === 1 ? 'payment' : 'payments'} queued.`);
    setBusy(false);
    if (err) setError(err); else onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} size="lg" busy={busy} error={error}
      title={n === undefined ? 'Sign off the release' : `Sign off the release of ${n} ${n === 1 ? 'payment' : 'payments'}`}
      description="You approve exactly what is listed here. Any change to these rows voids the approval."
      footer={<>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        {!iSignedFirst && <Button variant="primary" loading={busy} disabled={!canSign} onClick={() => void go()}>{secondTurn ? 'Sign as second approver' : dual ? 'Sign first' : 'Approve and release'}</Button>}
      </>}>
      {iSignedFirst && <Banner tone="info" title="Waiting for a second approver.">You signed first as {firstSigner!.name}. A different approver signs from their own session.</Banner>}
      {secondTurn && <Banner tone="info" title={`${firstSigner!.name} signed first.`}>Your signature releases the payments.</Banner>}
      {dual && !firstSigner && <Banner tone="info" title="Two approvers needed.">Above the approval limit. You sign first, then a different approver signs from their own session.</Banner>}
      {me && !canSign && <Banner tone="warn" title="Only an approver or the owner can sign.">Ask one of them to review this run.</Banner>}

      <div className="ap-sec">
        <h3 className="ap-h">Total by currency</h3>
        <table className="rails"><tbody>
          {[...groups.entries()].map(([c, g]) => (
            <tr key={c}><td>{rail ? rail(c) : c}{g.n > 0 && <span className="cell2 num">{g.n} {g.n === 1 ? 'payment' : 'payments'}</span>}</td><td className="num ra">{fmtAmt(g.minor, c)}</td></tr>
          ))}
        </tbody></table>
      </div>

      {card ? (
        <div className="ap-sec">
          <h3 className="ap-h">Vendors and amounts</h3>
          <div className="ap-scroll" tabIndex={0} role="region" aria-label="Payments in this release">
            <table className="rails"><tbody>
              {card.payments.map((p) => <tr key={p.rowId}><td>{p.vendor}<span className="cell2">Row {p.rowId}</span></td><td className="num">{p.account}</td><td className="num ra">{p.currency} {p.amount}</td></tr>)}
            </tbody></table>
          </div>
        </div>
      ) : <p className="hint">The vendor list loads from the live run. The totals and hash below come from the approval request.</p>}

      <div className="ap-sec">
        <h3 className="ap-h">Held rows, not in this release</h3>
        {card ? (
          card.excluded.count > 0 ? (
            <div className="ap-scroll" tabIndex={0} role="region" aria-label="Held rows">
              <table className="rails"><tbody>
                {card.excluded.rows.map((r) => <tr key={r.rowId}><td className="dim">{r.vendor}<span className="cell2">Row {r.rowId}</span></td><td className="dim ra">{reasonLabel(r.reason)}</td></tr>)}
              </tbody></table>
            </div>
          ) : <p className="hint">None.</p>
        ) : <p className="hint">{summary.held.length ? moneyList(summary.held) : 'None.'}</p>}
      </div>

      <div className="ap-sec">
        <h3 className="ap-h">Hash</h3>
        <div className="hashb">sha256 {hash}<br />binds vendor, amount, masked account and total</div>
      </div>

      <SignerLine me={me} />
      {dual && (
        <div className="signers ap-sec">
          <div><span>1. <b className="strong">{firstSigner?.name ?? 'First approver'}</b></span>{firstSigner ? <St k="ok">Signed</St> : <St k="mu">Pending</St>}</div>
          <div><span>2. <b className="strong">{secondTurn ? me?.name : 'Second approver'}</b></span><St k="mu">Pending</St></div>
        </div>
      )}
    </Dialog>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v));

export interface ToolSummary {
  tool: string;
  summary: string;
  args?: Record<string, unknown> | undefined;
  nameOf?: ((id: string) => string) | undefined;
}

function toolTitle(s: ToolSummary): string {
  const a = s.args;
  if (!a) return s.summary;
  const vendor = typeof a['vendorId'] === 'string' ? s.nameOf?.(a['vendorId']) ?? a['vendorId'] : '';
  if (s.tool === 'send_supplier_query') return `Email ${vendor || 'the supplier'}: ${str(a['subject'])}`;
  if (s.tool === 'update_vendor_bank') return `Change the bank details of ${vendor || 'a vendor'}`;
  return s.tool;
}

function ToolSummaryBody({ s }: { s: ToolSummary }) {
  const a = s.args;
  if (!a) return <p className="hint">{s.summary} The full arguments load from the live run.</p>;
  const rows = Array.isArray(a['rowIds']) ? (a['rowIds'] as number[]).join(', ') : '';
  const shown = Object.entries(a).filter(([k]) => !['body', 'runId'].includes(k));
  return (
    <>
      {s.tool === 'send_supplier_query' && <p>Sent to the address in the vendor master, not to an address taken from an email.{rows ? ` About row ${rows}.` : ''}</p>}
      {s.tool === 'update_vendor_bank' && <p>Call-back evidence: {str(a['callbackEvidence']) || 'none given'}</p>}
      {typeof a['body'] === 'string' && <div className="mail ap-mail">{a['body']}</div>}
      <div className="ap-sec">
        <h3 className="ap-h">Arguments</h3>
        <table className="rails"><tbody>
          {shown.map(([k, v]) => <tr key={k}><td>{k}</td><td className="num ra">{str(v)}</td></tr>)}
        </tbody></table>
      </div>
    </>
  );
}

/** Sign-off for send_supplier_query and update_vendor_bank. */
export function SignToolDialog({ open, onClose, runId, toolCallId, summary, me }: {
  open: boolean; onClose(): void; runId: string; toolCallId: string; summary: ToolSummary; me: CurrentUser | undefined;
}) {
  const sign = useSign();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = summary.tool === 'update_vendor_bank' && me?.role === 'clerk';
  const go = async () => {
    setBusy(true); setError(null);
    const err = await sign(runId, toolCallId, 'Approved. The agent runs it once.');
    setBusy(false);
    if (err) setError(err); else onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} size="md" busy={busy} error={error} title={toolTitle(summary)}
      description="The agent runs this once with these exact arguments. The server checks them again when it runs."
      footer={<>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={blocked || !me} onClick={() => void go()}>Approve</Button>
      </>}>
      {blocked && <Banner tone="warn" title="Only an approver or the owner can approve a bank detail change." />}
      <ToolSummaryBody s={summary} />
      <SignerLine me={me} />
    </Dialog>
  );
}

function Decided({ call }: { call: ApprovalCall }) {
  return call.state === 'denied'
    ? <div className="cfm r"><b>Rejected.</b> Nothing was paid{call.reason ? `: ${call.reason}` : '.'}</div>
    : <div className="cfm g"><b>Approved.</b> The agent runs it once with these exact arguments.</div>;
}

export function ReleaseApproval({ runId, call, card, settings, payouts }: { runId: string; call: ApprovalCall; card: ReleaseCard; settings?: Settings; payouts?: Payout[] }) {
  const me = useMe();
  const reject = useReject();
  const [signOpen, setSignOpen] = useState(false);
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
  const iSignedFirst = sameUser(first, me.data);
  const canSign = !!me.data && me.data.role !== 'clerk';
  const secondTurn = !!first && !iSignedFirst;
  const summary: ReleaseSummary = { totals: [], held: [], hash, dual: card.dualApproval, firstSigner: first, card };

  const doReject = () => void reject({ runId, toolCallId: call.id, title: 'Reject this release?', effect: 'Nothing will be paid and the agent’s release request is closed.', done: 'Rejected. Nothing was paid.' });

  let foot;
  if (call.state === 'allowed') {
    foot = (
      <div className="cfm g"><b>Approved{me.data ? ` by ${me.data.name}` : ''}.</b> Payouts per rail:
        {payouts && payouts.length > 0 ? (
          <table className="rails"><tbody>
            {[...new Set(payouts.map((p) => `${p.rail}|${p.amount.currency}`))].map((key) => {
              const [r, c] = key.split('|') as [string, string];
              const ps = payouts.filter((p) => p.rail === r && p.amount.currency === c);
              const st = ps.every((p) => p.status === 'paid') ? 'paid' : ps.some((p) => p.status === 'failed') ? 'failed' : ps[0]!.status;
              return <tr key={key}><td>{railLabel(r)}<span className="cell2 num">{ps.length} {ps.length === 1 ? 'payment' : 'payments'}, {c}</span></td><td><St k={st === 'paid' ? 'ok' : st === 'failed' ? 'no' : 'aw'}>{st}</St></td><td className="num ra">{fmtAmt(ps.reduce((m, p) => m + p.amount.amount, 0), ps[0]!.amount.currency)}</td></tr>;
            })}
          </tbody></table>
        ) : <p className="hint">Payouts appear here once the rails confirm them.</p>}
        <div className="btns"><Link className="b" to="/app/payouts">View payouts</Link></div>
      </div>
    );
  } else if (call.state === 'denied') foot = <Decided call={call} />;
  else if (me.data && !canSign) {
    foot = (
      <>
        <div className="cfm"><b>Only an approver or the owner can sign.</b> Ask one of them to review this run.</div>
        <div className="btns"><Button variant="danger" disabled={busy} onClick={doReject}>Reject</Button></div>
      </>
    );
  } else {
    foot = (
      <>
        {iSignedFirst && <div className="cfm"><b>Waiting for a second approver.</b> {first!.name} signed first. A different approver signs from their own account.</div>}
        <div className="btns">
          <Button variant="primary" onClick={() => setSignOpen(true)}>{iSignedFirst ? 'View sign-off' : secondTurn ? `Sign as second approver (${first!.name} signed first)` : card.dualApproval ? `Sign first: approve ${n} ${n === 1 ? 'payment' : 'payments'}` : `Approve ${n} ${n === 1 ? 'payment' : 'payments'}`}</Button>
          <Button variant="danger" disabled={busy} onClick={doReject}>Reject</Button>
        </div>
      </>
    );
  }

  return (
    <div className="apc">
      <TagBar em="Hash-bound">Approval</TagBar>
      <div className="pb">
        <h3>Release {n} {n === 1 ? 'payment' : 'payments'}</h3>
        <div className="num ap-sub">{card.total}</div>
        <table className="rails"><tbody>
          {[...groups.entries()].map(([c, g]) => (
            <tr key={c}><td>{rail(c)}<span className="cell2">rows {g.rows.join(', ')}</span></td><td className="num">{g.n}</td><td className="num ra">{fmtAmt(g.minor, c)}</td></tr>
          ))}
        </tbody></table>
        <button type="button" className="lnk sm1 ap-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'} the {n} {n === 1 ? 'payment' : 'payments'} and {card.excluded.count} held {card.excluded.count === 1 ? 'row' : 'rows'}</button>
        {open && (
          <table className="rails"><tbody>
            {card.payments.map((p) => <tr key={p.rowId}><td>Row {p.rowId}, {p.vendor}</td><td className="num">{p.account}</td><td className="num ra">{p.currency} {p.amount}</td></tr>)}
            {card.excluded.rows.map((r) => <tr key={`x${r.rowId}`}><td className="dim">Row {r.rowId}, {r.vendor}</td><td colSpan={2} className="dim sm1 ra">held: {reasonLabel(r.reason)}</td></tr>)}
          </tbody></table>
        )}
        <div className="hashb">sha256 {shortHash(hash)}<br />binds vendor, amount, masked account and total</div>
        <div className="signers">
          <div><span>1. <b className="strong">{first?.name ?? 'Approver'}</b></span>{call.state === 'allowed' || first ? <St k="ok">Signed</St> : <St k="mu">Pending</St>}</div>
          {card.dualApproval && <div><span>2. <b className="strong">{call.state === 'allowed' ? (first ? 'Second approver' : me.data?.name ?? 'Approver') : 'Waiting for a second approver'}</b></span>{call.state === 'allowed' ? <St k="ok">Signed</St> : <St k="mu">Pending</St>}</div>}
        </div>
        <p className="hint">{card.dualApproval ? 'Above the approval limit, so two different approvers must sign, each from their own account.' : 'Within approval limits. One signature releases it.'} {card.excluded.count > 0 ? `${card.excluded.count} held rows are not in this release.` : 'Held rows are never in this release.'}</p>
        {call.error && <p className="err" role="alert">{call.error}</p>}
        {foot}
      </div>
      <SignReleaseDialog open={signOpen} onClose={() => setSignOpen(false)} runId={runId} toolCallId={call.id} summary={summary} me={me.data} rail={rail} />
    </div>
  );
}

/** Any other gated tool call: send_supplier_query, update_vendor_bank. */
export function ToolApproval({ runId, runName, call, nameOf, showRun }: { runId: string; runName?: string; call: ApprovalCall; nameOf(id: string): string; showRun?: boolean }) {
  const me = useMe();
  const reject = useReject();
  const [signOpen, setSignOpen] = useState(false);
  const a = call.args;
  const blocked = call.name === 'update_vendor_bank' && me.data?.role === 'clerk';
  const summary: ToolSummary = { tool: call.name, summary: call.name, args: a, nameOf };
  const busy = call.state === 'sending';
  const pending = call.state === 'pending' || busy;
  const rows = Array.isArray(a['rowIds']) ? (a['rowIds'] as number[]).join(', ') : '';
  const ctx = call.name === 'send_supplier_query' ? `Sent to the address in the vendor master, not to an address taken from an email.${rows ? ` About row ${rows}.` : ''}`
    : call.name === 'update_vendor_bank' ? `Call-back evidence: ${str(a['callbackEvidence']) || 'none given'}`
    : '';
  const shown = Object.entries(a).filter(([k]) => !['body', 'runId'].includes(k)).map(([k, v]) => `${k}=${str(v)}`).join(' ');

  return (
    <div className="pn">
      <TagBar em={runName}>{call.name}</TagBar>
      <div className="pb">
        <h3 className="ap-title">{toolTitle(summary)}</h3>
        {ctx && <p className="ap-ctx">{ctx}</p>}
        {typeof a['body'] === 'string' && <div className="mail ap-mail">{a['body']}</div>}
        <div className="hashb">args {shown}<br />requested by the agent, checked again by the server when it runs</div>
        {call.error && <p className="err" role="alert">{call.error}</p>}
        {!pending ? <Decided call={call} /> : (
          <div className="ap-acts">
            {blocked ? <span className="hint">Only an approver or the owner can approve a bank detail change.</span> : <Button variant="primary" disabled={busy} onClick={() => setSignOpen(true)}>Review and approve</Button>}
            <Button variant="danger" disabled={busy} onClick={() => void reject({ runId, toolCallId: call.id, title: 'Reject this call?', effect: 'The agent is told it was rejected and continues without it.', done: 'Rejected.' })}>Reject</Button>
            {showRun && <Link className="ui-btn ui-btn-secondary ui-btn-md" to={`/app/runs/${runId}`}>Open run</Link>}
          </div>
        )}
      </div>
      <SignToolDialog open={signOpen} onClose={() => setSignOpen(false)} runId={runId} toolCallId={call.id} summary={summary} me={me.data} />
    </div>
  );
}

export function ExpiredNote({ runId }: { runId: string }): ReactNode {
  return (
    <div className="cfm ap-expired">
      <Badge tone="warn">Approval expired</Badge>{' '}
      The API restarted before anyone answered, so this request can no longer be signed. Run the case again to get a fresh request. <Link to={`/app/runs/${runId}`}>Open run</Link>
    </div>
  );
}
