import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { dateTime, dur, mask, money, moneyList, reasonLabel, shortCode, signalLabel, usd } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { railLabel } from '../../lib/labels';
import { Link } from '../../lib/router';
import type { RunState } from '../../lib/run';
import { pendingApprovals, useSession } from '../../lib/sessions';
import type { Ccy, InboxItem, PaymentDecision, ResultPayload, RunStatus, Vendor } from '../../lib/types';
import { asReleaseCard, ReleaseApproval, ToolApproval } from '../approval';
import { SessionList, SessionMeta } from '../session';
import { DChip, Empty, Head, LoadError, Marked, RunChip, Search, Seg, Skeleton, St, TagBar } from '../ui';
import { triggerLabel } from './Runs';

type Tab = 'board' | 'session' | 'payouts';
type Filter = 'all' | 'HOLD' | 'ADJUST' | 'RELEASE';

function statusOf(s: RunState): RunStatus {
  if (s.status === 'error') return 'failed';
  if (s.approvals.some((a) => a.name === 'release_payments' && a.state === 'denied')) return 'rejected';
  if (s.approvals.some((a) => a.name === 'release_payments' && a.state === 'allowed')) return 'approved';
  if (pendingApprovals(s).length) return 'awaiting_approval';
  return 'running';
}

/** Board refresh: when something that changes the decisions or payouts happens. */
function useResult(id: string, s: RunState) {
  const nTools = Object.values(s.lanes).reduce((n, l) => n + l.steps.filter((x) => x.status === 'done' && x.kind === 'tool').length, 0);
  const key = `${s.status}|${nTools}|${s.approvals.map((a) => a.state).join(',')}`;
  return useLoad(() => api.getResult(id), [id, key]);
}

const SRC = (s: { file: string; row?: number; page?: number }) => `${s.file}${s.row !== undefined ? ` row ${s.row}` : s.page !== undefined ? ` page ${s.page}` : ''}`;
const last4 = (s?: string) => (s ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-4);

function Evidence({ d, data, vendor, mail }: { d: PaymentDecision; data: ResultPayload; vendor?: Vendor; mail?: InboxItem }) {
  const p = data.payments?.find((x) => x.rowId === d.rowId);
  const name = data.vendors?.find((v) => v.vendorId === d.vendorId)?.name ?? vendor?.name ?? d.vendorId;
  const override = data.overrides.find((o) => o.rowId === d.rowId);
  const why = d.hits.map((h) => h.message).filter(Boolean);
  const checks = [...new Set(d.hits.map((h) => h.check))];
  const agent = d.hits.some((h) => h.origin === 'agent');
  const sources = [...new Set(d.hits.flatMap((h) => h.sources.map(SRC)))];
  const quotes = d.hits.flatMap((h) => h.sources.map((s) => s.quote ?? '')).filter(Boolean);
  const differs = !!(p && vendor?.bankMasked && last4(p.account) !== last4(vendor.bankMasked));
  const codeLabel = p?.currency === 'INR' ? 'IFSC' : p?.mode === 'ACH' ? 'Routing' : 'IBAN';
  return (
    <>
      <TagBar right={<DChip d={d.decision} />}>Evidence, row {d.rowId}</TagBar>
      <div className="pb ev">
        <h3>{name}</h3>
        <div className="sub1">{d.vendorId}{p ? `, invoice ${p.invoiceRefs.join(', ')}, ${p.mode}` : ''}</div>
        <div className="amts">
          <div><b>Run amount</b><span className="num">{money(d.requestedAmount, d.currency)}</span></div>
          <div><b>Payable</b><span className="num">{d.decision === 'HOLD' ? 'held' : money(d.payableAmount, d.currency)}</span></div>
        </div>
        {override && <div className="cfm r" style={{ marginTop: 12 }}><b>The agent proposed {override.proposed}. The code held it.</b> {override.reason}</div>}
        <h4>Why</h4>
        {why.length ? why.map((w, i) => <p key={i} className="why" style={{ marginBottom: 6 }}>{w}</p>) : <p className="why">Every check passed. Nothing to flag.</p>}
        {d.tds && <p className="why dim">TDS {d.tds.section}: {d.tds.ratePct}% of {money(d.tds.base, d.currency)} is {money(d.tds.amount, d.currency)}.</p>}
        {d.creditNotesApplied?.map((c) => <p key={c.docNo} className="why dim">Credit note {c.docNo}: {money(c.amount, d.currency)} taken off.</p>)}
        {d.needsDualApproval && <p className="why dim">A second approver must sign this payment.</p>}
        <h4>Checks</h4>
        <div className="cks">
          {d.hits.length === 0 && <span className="ck">27 passed</span>}
          {checks.map((c) => <span key={c} className="ck">{c}</span>)}
          {agent && <span className="ck ag">Agent hold</span>}
          {d.hits.map((h) => h.code).filter((c, i, a) => a.indexOf(c) === i).map((c) => <span key={c} className="ck rs" title={reasonLabel(c)}>{c}</span>)}
        </div>
        {sources.length > 0 && <><h4>Sources</h4><ul className="srcs">{sources.map((s) => <li key={s}>{s}</li>)}</ul></>}
        {p && (
          <>
            <h4>Bank details</h4>
            <table className="cmp">
              <thead><tr><th /><th>This run</th><th>Vendor master</th></tr></thead>
              <tbody>
                <tr><th>Account</th><td className={differs ? 'df' : ''}>{mask(p.account)}</td><td>{vendor?.bankMasked ? `…${last4(vendor.bankMasked)}` : 'not on file'}</td></tr>
                <tr><th>{codeLabel}</th><td colSpan={2}>{shortCode(p.ifscOrIban)}{p.bic ? `, BIC ${p.bic}` : ''}</td></tr>
                <tr><th>Verified</th><td colSpan={2}>{vendor?.bankVerifiedOn ?? <span style={{ color: '#a8200e' }}>not verified</span>}</td></tr>
              </tbody>
            </table>
            {vendor && vendor.flags.length > 0 && <div style={{ marginTop: 8 }}>{vendor.flags.map((f) => <span key={f.code} className="flag" title={f.detail}>{f.code}</span>)}</div>}
          </>
        )}
        {mail && (
          <>
            <h4>Email</h4>
            <div className="mail">
              <span className="hd">{`From: ${mail.from}${mail.replyTo ? `\nReply-To: ${mail.replyTo}` : ''}\nSubject: ${mail.subject}\nReceived: ${dateTime(mail.receivedAt)}`}</span>
              {'\n\n'}<Marked text={mail.excerpt} marks={quotes} />
            </div>
            {mail.signals.length > 0 && <div style={{ marginTop: 8 }}>{mail.signals.map((s) => <span key={s} className="flag">{signalLabel(s)}</span>)}</div>}
            <p className="mnote">{mail.signals.length ? 'Read by the agent. Marked parts led to the decision.' : 'Read by the agent. No risk found.'}</p>
          </>
        )}
      </div>
    </>
  );
}

function Board({ data, sel, setSel, vendors }: { data: ResultPayload; sel: number; setSel(n: number): void; vendors: Vendor[] }) {
  const [f, setF] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const all = data.result.decisions;
  const name = (id: string) => data.vendors?.find((v) => v.vendorId === id)?.name ?? vendors.find((v) => v.id === id)?.name ?? id;
  const c = { RELEASE: 0, ADJUST: 0, HOLD: 0 };
  for (const d of all) c[d.decision]++;
  const needle = q.trim().toLowerCase();
  const rows = all.filter((d) => {
    if (f !== 'all' && d.decision !== f) return false;
    const p = data.payments?.find((x) => x.rowId === d.rowId);
    return !needle || `${name(d.vendorId)} ${p?.invoiceRefs.join(' ') ?? ''} ${d.hits.map((h) => h.code).join(' ')} ${d.currency}`.toLowerCase().includes(needle);
  });
  const overruled = new Set(data.overrides.map((o) => o.rowId));
  const move = (dir: 1 | -1, from: number) => {
    const i = rows.findIndex((r) => r.rowId === from);
    const n = rows[i + dir];
    if (n) { setSel(n.rowId); requestAnimationFrame(() => document.querySelector<HTMLElement>(`tr[data-row="${n.rowId}"]`)?.focus()); }
  };
  return (
    <div className="pn">
      <div className="tools">
        <div className="l"><Seg label="Decision" value={f} onChange={setF} options={[['all', 'All', all.length], ['HOLD', 'Hold', c.HOLD], ['ADJUST', 'Adjust', c.ADJUST], ['RELEASE', 'Release', c.RELEASE]]} /></div>
        <div className="r"><Search value={q} onChange={setQ} placeholder="Search vendor, invoice, reason" /></div>
      </div>
      <div className="tw">
        {rows.length === 0 ? (
          <Empty title="No payments match." action={<button className="b" onClick={() => { setF('all'); setQ(''); }}>Clear filters</button>}>Try another filter, or search by vendor name, invoice number or reason code.</Empty>
        ) : (
          <table className="t" style={{ minWidth: 600 }}>
            <thead><tr><th>#</th><th>Vendor</th><th className="r">Amount</th><th>Decision</th><th>Reasons</th></tr></thead>
            <tbody>
              {rows.map((d) => {
                const p = data.payments?.find((x) => x.rowId === d.rowId);
                const codes = [...new Set(d.hits.map((h) => h.code))];
                return (
                  <tr key={d.rowId} data-row={d.rowId} className={`rk${d.rowId === sel ? ' on' : ''}`} tabIndex={0} aria-selected={d.rowId === sel}
                    onClick={() => { setSel(d.rowId); if (window.innerWidth < 1240) document.getElementById('evp')?.scrollIntoView({ block: 'start' }); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(d.rowId); }
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1, d.rowId); }
                    }}>
                    <td className="num dim">{d.rowId}</td>
                    <td className="nm">{name(d.vendorId)}<span className="cell2">{p ? `${p.invoiceRefs.join(', ')}, ${d.currency}, ${p.mode}` : d.currency}</span></td>
                    <td className="r num">{money(d.requestedAmount, d.currency)}{d.decision === 'ADJUST' && <span className="cell2">pay {money(d.payableAmount, d.currency)}</span>}</td>
                    <td><DChip d={d.decision} />{overruled.has(d.rowId) && <span className="cell2">code overruled the agent</span>}</td>
                    <td className="mono11">{codes.length ? codes.map((x) => <div key={x}>{x}</div>) : <span className="dim">none</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function DSum({ data }: { data: ResultPayload }) {
  const ds = data.result.decisions;
  const part = (k: PaymentDecision['decision']) => ds.filter((d) => d.decision === k);
  const list = (k: PaymentDecision['decision'], held = false) => moneyList(part(k).map((d) => ({ amount: held ? d.requestedAmount : d.payableAmount, currency: d.currency as Ccy })));
  return (
    <div className="dsum">
      <div><div className="h"><b style={{ color: 'var(--rel)' }}>{part('RELEASE').length}</b><span>Release</span></div><div className="a">{list('RELEASE')}</div></div>
      <div><div className="h"><b style={{ color: '#b87800' }}>{part('ADJUST').length}</b><span>Adjust</span></div><div className="a">{list('ADJUST')}</div></div>
      <div><div className="h"><b style={{ color: 'var(--hold)' }}>{part('HOLD').length}</b><span>Hold</span></div><div className="a">{list('HOLD', true)}</div></div>
    </div>
  );
}

export function RunReview({ id }: { id: string }) {
  const s = useSession(id);
  const runs = useLoad(() => api.listRuns(), [id, s.status]);
  const result = useResult(id, s);
  const payouts = useLoad(() => api.runPayouts(id).catch(() => []), [id, s.approvals.map((a) => a.state).join(',')], 5000);
  const vendors = useLoad(() => api.listVendors().catch(() => [] as Vendor[]), []);
  const inbox = useLoad(() => api.listInbox().catch(() => [] as InboxItem[]), []);
  const settings = useLoad(() => api.getSettings(), []);
  const [tab, setTab] = useState<Tab>('board');
  const [sel, setSel] = useState<number | null>(() => Number(new URLSearchParams(location.search).get('row')) || null);

  const sum = runs.data?.find((r) => r.id === id);
  const data = result.data ?? null;
  const status: RunStatus = sum?.status ?? statusOf(s);
  const name = sum?.name ?? (runs.data ? 'Run' : '…');

  const decisions = data?.result.decisions ?? [];
  const firstHold = decisions.find((d) => d.decision === 'HOLD' && d.hits.some((h) => h.code === 'UNVERIFIED_BANK_CHANGE')) ?? decisions.find((d) => d.decision === 'HOLD') ?? decisions[0];
  const selected = decisions.find((d) => d.rowId === sel) ?? firstHold;
  useEffect(() => { if (sel === null && firstHold) setSel(firstHold.rowId); }, [sel, firstHold]);

  const vlist = vendors.data ?? [];
  const nameOf = (vid: string) => data?.vendors?.find((v) => v.vendorId === vid)?.name ?? vlist.find((v) => v.id === vid)?.name ?? vid;
  const mailFor = (vid: string) => {
    const m = (inbox.data ?? []).filter((x) => x.vendorId === vid);
    return m.find((x) => x.signals.length) ?? m[0];
  };
  const approvals = useMemo(() => [...s.approvals].sort((a, b) => Number(b.name === 'release_payments') - Number(a.name === 'release_payments')), [s.approvals]);
  const live = s.status === 'running' || s.status === 'waiting' || s.status === 'starting';
  const steps = Object.values(s.lanes).reduce((n, l) => n + l.steps.filter((x) => x.kind !== 'message').length, 0);
  const url = s.started?.sessionUrl;
  const outbox = data?.outbox ?? [];

  if (runs.data && !sum && s.status !== 'idle' && s.status !== 'starting' && s.noSession) {
    return (<><Head crumbs={[['Runs', '/app/runs'], [id]]} title="Run not found" /><div className="pn"><Empty title="This run is not in the workspace." action={<Link className="b" to="/app/runs">Back to runs</Link>}>It may have been removed, or the link is wrong.</Empty></div></>);
  }

  if (runs.error && !runs.data) {
    return (<><Head crumbs={[['Runs', '/app/runs'], [id]]} title="Run review" /><LoadError error={runs.error} retry={() => { runs.reload(); result.reload(); }} /></>);
  }

  const approvalCards = approvals.map((c) => {
    const card = c.name === 'release_payments' ? asReleaseCard(c.args) : null;
    return card
      ? <ReleaseApproval key={c.id} runId={id} call={c} card={card} {...(settings.data ? { settings: settings.data } : {})} {...(payouts.data ? { payouts: payouts.data } : {})} />
      : <ToolApproval key={c.id} runId={id} call={c} nameOf={nameOf} />;
  });

  const sessionPanel = (compact: boolean) => (
    <div className="pn">
      <TagBar em={<span className="tfl">runs on TrueForge</span>}>{live ? 'Agent session, live' : 'Agent session'}</TagBar>
      {s.noSession && steps === 0
        ? <div className="empty"><h3>The live session has ended.</h3><p>This run finished before the agent API last restarted, so its step-by-step session is not kept here. Its decisions, payouts and audit trail are.{url ? ' The full session is in TrueForge.' : ''}</p></div>
        : <SessionList s={s} notes={!compact} {...(compact ? { last: 8 } : {})} live={live} />}
    </div>
  );

  return (
    <>
      <Head crumbs={[['Runs', '/app/runs'], [name]]} title={<>{name} <RunChip s={status} /></>}
        acts={<>{url && <a className="b" href={url} target="_blank" rel="noreferrer">Open in TrueForge</a>}<Link className="b" to={`/app/audit?run=${encodeURIComponent(id)}`}>Audit trail</Link></>} />
      <div className="rmeta">
        <div><b>Source</b>{sum?.source ?? '…'}</div>
        <div><b>Payments</b>{sum?.payments ?? decisions.length ?? '…'}</div>
        <div><b>Trigger</b>{sum ? triggerLabel(sum.trigger) : '…'}</div>
        <div><b>Model</b>{(s.started?.model ?? sum?.model ?? '…').replace(/^tfgateway\//, '')}</div>
        <div><b>Cost</b>{sum?.costUsd !== undefined ? usd(sum.costUsd) : s.status === 'done' ? usd(s.cost) : '…'}</div>
        <div><b>Time</b>{dur(sum?.durationMs)}</div>
        <div><b>Started</b>{sum ? dateTime(sum.startedAt) : '…'}</div>
      </div>
      {s.error && <p className="err" role="alert">{s.error}</p>}
      <div className="tabs" role="tablist">
        {([['board', 'Decisions', decisions.length], ['session', 'Agent session', steps], ['payouts', 'Payouts and emails', (payouts.data?.length ?? 0) + outbox.length]] as [Tab, string, number][]).map(([t, label, n]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{label}<span className="n">{n}</span></button>
        ))}
      </div>

      {tab === 'board' && (!data ? (
        <div className="sgrid">
          {sessionPanel(false)}
          <div className="pn"><TagBar em={result.loading ? 'Loading' : 'Waiting'}>Decision board</TagBar>
            {result.error && !result.loading ? <div className="empty"><h3>Could not load the board.</h3><p className="err">{result.error}</p><button className="b" style={{ marginTop: 12 }} onClick={result.reload}>Try again</button></div> : (
              <>
                <Skeleton lines={9} />
                <p className="hint pb" style={{ paddingTop: 0 }}>Code checks run first. The board appears when the agent proposes decisions.</p>
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <DSum data={data} />
          {data.stage === 'provisional' && <div className="banner"><b>Provisional: code checks only.</b> The agent has not read the documents and emails yet, so unread documents show as held. This updates when it finishes.</div>}
          {data.finalisedBy === 'watchdog' && <div className="banner"><b>Finalised by the watchdog.</b> The agent ran out of time. These decisions come from the code checks and what the agent had recorded. Nothing was released on its own.</div>}
          {data.result.runFlags.length > 0 && <div className="banner">{data.result.runFlags.map((h, i) => <div key={i}>{h.message}</div>)}</div>}
          <div className="rgrid">
            <Board data={data} sel={selected?.rowId ?? 0} setSel={setSel} vendors={vlist} />
            <div className="rside">
              {approvalCards.filter((_, i) => approvals[i]!.name === 'release_payments')}
              {approvals.length === 0 && live && <div className="pn"><TagBar>Approval</TagBar><p className="pb hint" style={{ marginTop: 0 }}>The approval card appears here when the agent asks to release payments.</p></div>}
              {s.status === 'running' && sessionPanel(true)}
              {selected && <div className="pn" id="evp"><Evidence d={selected} data={data} {...(vlist.find((v) => v.id === selected.vendorId) ? { vendor: vlist.find((v) => v.id === selected.vendorId)! } : {})} {...(mailFor(selected.vendorId) ? { mail: mailFor(selected.vendorId)! } : {})} /></div>}
              {approvalCards.filter((_, i) => approvals[i]!.name !== 'release_payments')}
            </div>
          </div>
          {data.rejectedFindings.length > 0 && (
            <details className="pn" style={{ marginTop: 16 }}>
              <summary className="pb" style={{ cursor: 'pointer' }}>{data.rejectedFindings.length} agent {data.rejectedFindings.length === 1 ? 'finding' : 'findings'} ignored by the gate</summary>
              <div className="pb" style={{ paddingTop: 0 }}>{data.rejectedFindings.map((r, i) => <p key={i} className="why"><b>{r.finding.summary}</b> {r.reason}</p>)}</div>
            </details>
          )}
        </>
      ))}

      {tab === 'session' && (
        <div className="sgrid">
          {sessionPanel(false)}
          <div className="pn">
            <TagBar>Session</TagBar>
            <div className="pb">
              <SessionMeta s={s} {...(sum ? { model: sum.model } : {})} />
              <p className="hint" style={{ marginTop: 14 }}>The agent can add holds. It cannot remove them. Releasing money, emailing a supplier or changing bank details pauses for your approval.</p>
              {url ? <a className="b wide" style={{ marginTop: 12 }} href={url} target="_blank" rel="noreferrer">Open in TrueForge</a> : null}
              {pendingApprovals(s).length > 0 && <button className="b pri wide" style={{ marginTop: 8 }} onClick={() => setTab('board')}>Review {pendingApprovals(s).length} waiting {pendingApprovals(s).length === 1 ? 'approval' : 'approvals'}</button>}
            </div>
          </div>
        </div>
      )}

      {tab === 'payouts' && (
        <>
          <div className="pn">
            <TagBar right={data && <a className="lnk sm1" href={api.fileUrl(id, 'bank_upload.csv')} download>bank_upload.csv</a>}>Payouts</TagBar>
            <div className="tw">
              {!payouts.data ? <Skeleton lines={4} /> : payouts.data.length === 0 ? (
                <Empty title="Nothing has been paid.">{status === 'rejected' ? 'The release was rejected, so nothing was paid.' : 'Payouts appear here after the release is signed. Held rows are never paid.'}</Empty>
              ) : (
                <table className="t" style={{ minWidth: 820 }}>
                  <thead><tr><th>#</th><th>Vendor</th><th>Rail</th><th>Reference</th><th className="r">Amount</th><th>Status</th><th>Updated</th></tr></thead>
                  <tbody>
                    {payouts.data.map((p) => (
                      <tr key={`${p.rowId}${p.reference}`}>
                        <td className="num dim">{p.rowId}</td><td className="nm">{p.vendorName}{p.reason && <span className="cell2" style={{ color: '#a8200e' }}>{p.reason}</span>}</td>
                        <td>{railLabel(p.rail)}</td><td className="num">{p.reference}</td><td className="r num">{money(p.amount.amount, p.amount.currency)}</td>
                        <td><St k={p.status === 'paid' ? 'ok' : p.status === 'failed' || p.status === 'reversed' ? 'no' : p.status === 'sent' ? 'wt' : 'aw'}>{p.status}</St></td>
                        <td className="num">{dateTime(p.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          <div className="pn">
            <TagBar em={`${outbox.length} sent`}>Supplier emails</TagBar>
            {outbox.length === 0 ? <Empty title="No emails sent.">Supplier queries the agent drafts wait for your approval, then show here.</Empty> : (
              <ul className="outbox">
                {outbox.map((m) => (
                  <li key={m.id}><details><summary><b>{m.subject}</b><span className="dim sm1">To {m.to}{m.vendorId ? `, ${nameOf(m.vendorId)}` : ''}</span></summary><div className="mail" style={{ margin: '8px 0 4px' }}>{m.body}</div></details></li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </>
  );
}
