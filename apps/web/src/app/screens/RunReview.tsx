import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { api, pagedRaw } from '../../lib/api';
import { dateTime, dur, mask, money, moneyList, reasonLabel, shortCode, signalLabel, usd } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { railLabel } from '../../lib/labels';
import { Link } from '../../lib/router';
import type { RunState } from '../../lib/run';
import { pendingApprovals, useSession } from '../../lib/sessions';
import type { Ccy, InboxItem, OutboxItem, Payout, PaymentDecision, PaymentRow, ResultPayload, RunStatus, Vendor } from '../../lib/types';
import { Banner, Button, DataTable, Drawer, EmptyState, Skeleton, StatusPill, Tabs, toast, Tooltip, useUrlState, type Column, type TabDef } from '../../components';
import { asReleaseCard, ReleaseApproval, ToolApproval } from '../approval';
import { SessionList, SessionMeta } from '../session';
import { Head, Marked, RunChip, Search, Seg, St, TagBar } from '../ui';
import { triggerLabel } from './Runs';

type Filter = 'all' | 'HOLD' | 'ADJUST' | 'RELEASE';
type Kind = PaymentDecision['decision'];

const DOCK = '(min-width: 1240px)';
const RANK: Record<Kind, number> = { HOLD: 0, ADJUST: 1, RELEASE: 2 };

function useDocked(): boolean {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(DOCK); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); },
    () => matchMedia(DOCK).matches,
    () => false,
  );
}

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
const caseName = (src: string) => src.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || src;

interface Lookup {
  payments: Map<number, PaymentRow>;
  overrides: Map<number, ResultPayload['overrides'][number]>;
  vendors: Map<string, Vendor>;
  names: Map<string, string>;
  mail: Map<string, InboxItem>;
}

function EvidenceBody({ d, lk }: { d: PaymentDecision; lk: Lookup }) {
  const p = lk.payments.get(d.rowId);
  const vendor = lk.vendors.get(d.vendorId);
  const mail = lk.mail.get(d.vendorId);
  const name = lk.names.get(d.vendorId) ?? d.vendorId;
  const override = lk.overrides.get(d.rowId);
  const why = d.hits.map((h) => h.message).filter(Boolean);
  const checks = [...new Set(d.hits.map((h) => h.check))];
  const agent = d.hits.some((h) => h.origin === 'agent');
  const sources = [...new Set(d.hits.flatMap((h) => h.sources.map(SRC)))];
  const quotes = d.hits.flatMap((h) => h.sources.map((s) => s.quote ?? '')).filter(Boolean);
  const differs = !!(p && vendor?.bankMasked && last4(p.account) !== last4(vendor.bankMasked));
  const codeLabel = p?.currency === 'INR' ? 'IFSC' : p?.mode === 'ACH' ? 'Routing' : 'IBAN';
  return (
    <div className="ev">
      <h3>{name} <StatusPill status={d.decision} /></h3>
      <div className="sub1">{d.vendorId}{p ? `, invoice ${p.invoiceRefs.join(', ')}, ${p.mode}` : ''}</div>
      <div className="amts">
        <div><b>Run amount</b><span className="num">{money(d.requestedAmount, d.currency)}</span></div>
        <div><b>Payable</b><span className="num">{d.decision === 'HOLD' ? 'held' : money(d.payableAmount, d.currency)}</span></div>
      </div>
      {override && <div className="cfm r rv-gap"><b>The agent proposed {override.proposed}. The code held it.</b> {override.reason}</div>}
      <h4>Why</h4>
      {why.length ? why.map((w, i) => <p key={i} className="why rv-why">{w}</p>) : <p className="why">Every check passed. Nothing to flag.</p>}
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
              <tr><th>Verified</th><td colSpan={2}>{vendor?.bankVerifiedOn ?? <span className="rv-neg">not verified</span>}</td></tr>
            </tbody>
          </table>
          {vendor && vendor.flags.length > 0 && <div className="rv-gap-s">{vendor.flags.map((f) => <span key={f.code} className="flag" title={f.detail}>{f.code}</span>)}</div>}
        </>
      )}
      {mail && (
        <>
          <h4>Email</h4>
          <div className="mail">
            <span className="hd">{`From: ${mail.from}${mail.replyTo ? `\nReply-To: ${mail.replyTo}` : ''}\nSubject: ${mail.subject}\nReceived: ${dateTime(mail.receivedAt)}`}</span>
            {'\n\n'}<Marked text={mail.excerpt} marks={quotes} />
          </div>
          {mail.signals.length > 0 && <div className="rv-gap-s">{mail.signals.map((s) => <span key={s} className="flag">{signalLabel(s)}</span>)}</div>}
          <p className="mnote">{mail.signals.length ? 'Read by the agent. Marked parts led to the decision.' : 'Read by the agent. No risk found.'}</p>
        </>
      )}
    </div>
  );
}

function Board({ data, sel, onPick, lk }: { data: ResultPayload; sel: number | undefined; onPick(d: PaymentDecision): void; lk: Lookup }) {
  const [f, setF] = useUrlState('f');
  const [q, setQ] = useUrlState('q');
  const filter: Filter = f === 'HOLD' || f === 'ADJUST' || f === 'RELEASE' ? f : 'all';
  const query = q ?? '';
  const all = data.result.decisions;
  const nameOf = (id: string) => lk.names.get(id) ?? id;
  const c = { RELEASE: 0, ADJUST: 0, HOLD: 0 };
  for (const d of all) c[d.decision]++;
  const needle = query.trim().toLowerCase();
  const rows = useMemo(() => all.filter((d) => {
    if (filter !== 'all' && d.decision !== filter) return false;
    if (!needle) return true;
    const p = lk.payments.get(d.rowId);
    return `${lk.names.get(d.vendorId) ?? d.vendorId} ${p?.invoiceRefs.join(' ') ?? ''} ${d.hits.map((h) => h.code).join(' ')} ${d.currency}`.toLowerCase().includes(needle);
  }), [all, filter, needle, lk]);
  const codesOf = (d: PaymentDecision) => [...new Set(d.hits.map((h) => h.code))];
  const columns: Column<PaymentDecision>[] = [
    { key: 'row', header: '#', width: 64, cell: (d) => <span className="num dim">{d.rowId}</span>, sortValue: (d) => d.rowId },
    {
      key: 'vendor', header: 'Vendor', sortValue: (d) => nameOf(d.vendorId),
      cell: (d) => { const p = lk.payments.get(d.rowId); return <span className="nm">{nameOf(d.vendorId)}<span className="cell2">{p ? `${p.invoiceRefs.join(', ')}, ${d.currency}, ${p.mode}` : d.currency}</span></span>; },
    },
    {
      key: 'amount', header: 'Amount', align: 'right', width: 150, sortValue: (d) => d.requestedAmount,
      cell: (d) => <span className="num">{money(d.requestedAmount, d.currency)}{d.decision === 'ADJUST' && <span className="cell2">pay {money(d.payableAmount, d.currency)}</span>}</span>,
    },
    {
      key: 'decision', header: 'Decision', width: 150, sortValue: (d) => RANK[d.decision],
      cell: (d) => <><StatusPill status={d.decision} />{lk.overrides.has(d.rowId) && <span className="cell2">code overruled the agent</span>}</>,
    },
    {
      key: 'reasons', header: 'Reasons', width: 190, truncate: true, sortValue: (d) => codesOf(d).join(' '),
      cell: (d) => codesOf(d).join(', ') || 'none', title: (d) => codesOf(d).map((x) => `${x}: ${reasonLabel(x)}`).join('\n'),
    },
  ];
  return (
    <div className="pn">
      <div className="tools">
        <div className="l"><Seg label="Decision" value={filter} onChange={(v) => setF(v === 'all' ? null : v)} options={[['all', 'All', all.length], ['HOLD', 'Hold', c.HOLD], ['ADJUST', 'Adjust', c.ADJUST], ['RELEASE', 'Release', c.RELEASE]]} /></div>
        <div className="r"><Search value={query} onChange={(v) => setQ(v || null)} placeholder="Search vendor, invoice, reason" /></div>
      </div>
      <DataTable caption="Payment decisions" rows={rows} rowKey={(d) => String(d.rowId)} columns={columns} onRowActivate={onPick}
        activeKey={sel !== undefined ? String(sel) : undefined} maxHeight={620} rowHeight={58}
        empty={<EmptyState compact title="No payments match." action={<Button size="sm" onClick={() => { setF(null); setQ(null); }}>Clear filters</Button>}>Try another filter, or search by vendor name, invoice number or reason code.</EmptyState>} />
    </div>
  );
}

function DSum({ data }: { data: ResultPayload }) {
  const ds = data.result.decisions;
  const part = (k: Kind) => ds.filter((d) => d.decision === k);
  const list = (k: Kind, held = false) => moneyList(part(k).map((d) => ({ amount: held ? d.requestedAmount : d.payableAmount, currency: d.currency as Ccy })));
  return (
    <div className="dsum">
      <div className="rel"><div className="h"><b>{part('RELEASE').length}</b><span>Release</span></div><div className="a">{list('RELEASE')}</div></div>
      <div className="adj"><div className="h"><b>{part('ADJUST').length}</b><span>Adjust</span></div><div className="a">{list('ADJUST')}</div></div>
      <div className="hold"><div className="h"><b>{part('HOLD').length}</b><span>Hold</span></div><div className="a">{list('HOLD', true)}</div></div>
    </div>
  );
}

const PAY_TONE = (st: Payout['status']) => (st === 'paid' ? 'ok' : st === 'failed' || st === 'reversed' ? 'no' : st === 'sent' ? 'wt' : 'aw');
const payKey = (p: Payout) => `${p.rowId}~${p.reference}`;

function PayoutDetail({ p }: { p: Payout }) {
  return (
    <dl className="kv2 rv-kv">
      <dt>Vendor</dt><dd>{p.vendorName}</dd>
      <dt>Row</dt><dd className="num">{p.rowId}</dd>
      <dt>Rail</dt><dd>{railLabel(p.rail)}</dd>
      <dt>Reference</dt><dd className="num">{p.reference}</dd>
      <dt>Amount</dt><dd className="num">{money(p.amount.amount, p.amount.currency)}</dd>
      <dt>Status</dt><dd><St k={PAY_TONE(p.status)}>{p.status}</St></dd>
      <dt>Provider ID</dt><dd className="num">{p.providerId ?? 'not issued'}</dd>
      {p.reason && <><dt>Reason</dt><dd className="rv-neg">{p.reason}</dd></>}
      <dt>Updated</dt><dd className="num">{dateTime(p.updatedAt)}</dd>
    </dl>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return <div className="rv-panel">{children}</div>;
}

export function RunReview({ id }: { id: string }) {
  const s = useSession(id);
  const runs = useLoad(() => pagedRaw.run(id), [id, s.status]);
  const result = useResult(id, s);
  const payouts = useLoad(() => api.runPayouts(id).catch(() => []), [id, s.approvals.map((a) => a.state).join(',')], 5000);
  const settings = useLoad(() => api.getSettings(), []);
  const [row, setRow] = useUrlState('row');
  const [payParam, setPayParam] = useUrlState('payout');
  const [mailParam, setMailParam] = useUrlState('email');
  const [, setTab] = useUrlState('tab');
  const docked = useDocked();

  const sum = runs.data ?? undefined;
  const data = result.data ?? null;
  const status: RunStatus = sum?.status ?? statusOf(s);
  const name = sum?.name ?? (runs.data !== undefined ? 'Run' : '…');

  const decisions = useMemo(() => data?.result.decisions ?? [], [data]);
  const vendorKey = useMemo(() => [...new Set(decisions.map((d) => d.vendorId))].sort().join(','), [decisions]);
  const vendors = useLoad(() => (vendorKey ? pagedRaw.vendorsByIds(vendorKey.split(',')).catch(() => [] as Vendor[]) : Promise.resolve([] as Vendor[])), [vendorKey]);
  const inbox = useLoad(() => (vendorKey ? pagedRaw.inboxByVendors(vendorKey.split(',')).catch(() => [] as InboxItem[]) : Promise.resolve([] as InboxItem[])), [vendorKey]);
  const byRow = useMemo(() => new Map(decisions.map((d) => [d.rowId, d])), [decisions]);
  const firstHold = decisions.find((d) => d.decision === 'HOLD' && d.hits.some((h) => h.code === 'UNVERIFIED_BANK_CHANGE')) ?? decisions.find((d) => d.decision === 'HOLD') ?? decisions[0];
  const picked = row !== null ? byRow.get(Number(row)) : undefined;
  const selected = picked ?? (docked ? firstHold : undefined);

  const lk = useMemo<Lookup>(() => {
    const vlist = vendors.data ?? [];
    const names = new Map<string, string>(vlist.map((v) => [v.id, v.name]));
    for (const v of data?.vendors ?? []) names.set(v.vendorId, v.name);
    const mail = new Map<string, InboxItem>();
    for (const m of inbox.data ?? []) {
      if (!m.vendorId) continue;
      const cur = mail.get(m.vendorId);
      if (!cur || (!cur.signals.length && m.signals.length)) mail.set(m.vendorId, m);
    }
    return {
      payments: new Map((data?.payments ?? []).map((p) => [p.rowId, p])),
      overrides: new Map((data?.overrides ?? []).map((o) => [o.rowId, o])),
      vendors: new Map(vlist.map((v) => [v.id, v])),
      names, mail,
    };
  }, [data, vendors.data, inbox.data]);
  const nameOf = (vid: string) => lk.names.get(vid) ?? vid;

  const approvals = useMemo(() => [...s.approvals].sort((a, b) => Number(b.name === 'release_payments') - Number(a.name === 'release_payments')), [s.approvals]);
  const live = s.status === 'running' || s.status === 'waiting' || s.status === 'starting';
  const steps = Object.values(s.lanes).reduce((n, l) => n + l.steps.filter((x) => x.kind !== 'message').length, 0);
  const url = s.started?.sessionUrl;
  const outbox = useMemo(() => data?.outbox ?? [], [data]);
  const payList = payouts.data;
  const payByKey = useMemo(() => new Map((payList ?? []).map((p) => [payKey(p), p])), [payList]);
  const mailById = useMemo(() => new Map(outbox.map((m) => [m.id, m])), [outbox]);
  const payOpen = payParam !== null ? payByKey.get(payParam) : undefined;
  const mailOpen = mailParam !== null ? mailById.get(mailParam) : undefined;

  useEffect(() => { if (s.error) toast.error(s.error); }, [s.error]);

  if (runs.data === null && s.status !== 'idle' && s.status !== 'starting' && s.noSession) {
    return (<><Head crumbs={[['Runs', '/app/runs'], [id]]} title="Run not found" /><div className="pn"><EmptyState title="This run is not in the workspace." action={<Link className="ui-btn ui-btn-secondary ui-btn-md" to="/app/runs">Back to runs</Link>}>It may have been removed, or the link is wrong.</EmptyState></div></>);
  }

  if (runs.error && runs.data === undefined) {
    return (<><Head crumbs={[['Runs', '/app/runs'], [id]]} title="Run review" /><Banner tone="error" title="Could not load this run." onRetry={() => { runs.reload(); result.reload(); }}>{runs.error}</Banner></>);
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
        ? <EmptyState compact title="The live session has ended.">This run finished before the agent API last restarted, so its step-by-step session is not kept here. Its decisions, payouts and audit trail are.{url ? ' The full session is in TrueForge.' : ''}</EmptyState>
        : <SessionList s={s} notes={!compact} {...(compact ? { last: 8 } : {})} live={live} />}
    </div>
  );

  const pick = (d: PaymentDecision) => setRow(String(d.rowId), { push: !docked });
  const waiting = pendingApprovals(s).length;

  const board = !data ? (
    <div className="sgrid">
      {sessionPanel(false)}
      <div className="pn"><TagBar em={result.loading ? 'Loading' : 'Waiting'}>Decision board</TagBar>
        {result.error && !result.loading ? <Banner tone="error" title="Could not load the board." onRetry={result.reload}>{result.error}</Banner> : (
          <>
            <Skeleton lines={9} />
            <p className="hint pb rv-flush">Code checks run first. The board appears when the agent proposes decisions.</p>
          </>
        )}
      </div>
    </div>
  ) : (
    <>
      <DSum data={data} />
      {data.stage === 'provisional' && <Banner tone="warn" title="Provisional: code checks only." className="rv-banner">The agent has not read the documents and emails yet, so unread documents show as held. This updates when it finishes.</Banner>}
      {data.finalisedBy === 'watchdog' && <Banner tone="warn" title="Finalised by the watchdog." className="rv-banner">The agent ran out of time. These decisions come from the code checks and what the agent had recorded. Nothing was released on its own.</Banner>}
      {data.result.runFlags.length > 0 && <Banner tone="warn" className="rv-banner">{data.result.runFlags.map((h, i) => <div key={i}>{h.message}</div>)}</Banner>}
      <div className="rgrid">
        <Board data={data} sel={selected?.rowId} onPick={pick} lk={lk} />
        <div className={`rside${docked ? ' is-docked' : ''}`}>
          {approvalCards.filter((_, i) => approvals[i]!.name === 'release_payments')}
          {approvals.length === 0 && live && <div className="pn"><TagBar>Approval</TagBar><p className="pb hint rv-flush">The approval card appears here when the agent asks to release payments.</p></div>}
          {s.status === 'running' && sessionPanel(true)}
          {docked && selected && <div className="pn" id="evp"><TagBar>Evidence, row {selected.rowId}</TagBar><EvidenceBody d={selected} lk={lk} /></div>}
          {approvalCards.filter((_, i) => approvals[i]!.name !== 'release_payments')}
        </div>
      </div>
      {data.rejectedFindings.length > 0 && (
        <details className="pn rv-find">
          <summary className="pb">{data.rejectedFindings.length} agent {data.rejectedFindings.length === 1 ? 'finding' : 'findings'} ignored by the gate</summary>
          <div className="pb rv-flush">{data.rejectedFindings.map((r, i) => <p key={i} className="why"><b>{r.finding.summary}</b> {r.reason}</p>)}</div>
        </details>
      )}
    </>
  );

  const payCols: Column<Payout>[] = [
    { key: 'row', header: '#', width: 56, sortValue: (p) => p.rowId, cell: (p) => <span className="num dim">{p.rowId}</span> },
    { key: 'vendor', header: 'Vendor', sortValue: (p) => p.vendorName, cell: (p) => <span className="nm">{p.vendorName}{p.reason && <span className="cell2 rv-neg">{p.reason}</span>}</span> },
    { key: 'rail', header: 'Rail', width: 120, sortValue: (p) => p.rail, cell: (p) => railLabel(p.rail) },
    { key: 'ref', header: 'Reference', width: 150, truncate: true, cell: (p) => p.reference },
    { key: 'amount', header: 'Amount', align: 'right', width: 140, sortValue: (p) => p.amount.amount, cell: (p) => <span className="num">{money(p.amount.amount, p.amount.currency)}</span> },
    { key: 'status', header: 'Status', width: 110, sortValue: (p) => p.status, cell: (p) => <St k={PAY_TONE(p.status)}>{p.status}</St> },
    { key: 'updated', header: 'Updated', width: 160, sortValue: (p) => p.updatedAt, cell: (p) => <span className="num">{dateTime(p.updatedAt)}</span> },
  ];
  const mailCols: Column<OutboxItem>[] = [
    { key: 'subject', header: 'Subject', truncate: true, sortValue: (m) => m.subject, cell: (m) => m.subject },
    { key: 'to', header: 'To', width: 240, truncate: true, sortValue: (m) => m.to, cell: (m) => m.to },
    { key: 'vendor', header: 'Vendor', width: 180, truncate: true, sortValue: (m) => (m.vendorId ? nameOf(m.vendorId) : ''), cell: (m) => (m.vendorId ? nameOf(m.vendorId) : '') },
    { key: 'sent', header: 'Sent', width: 160, sortValue: (m) => m.sentAt ?? '', cell: (m) => <span className="num">{m.sentAt ? dateTime(m.sentAt) : 'queued'}</span> },
  ];

  const tabs: TabDef[] = [
    { id: 'board', label: 'Decisions', count: decisions.length, panel: board },
    {
      id: 'session', label: 'Agent session', count: steps,
      panel: (
        <div className="sgrid">
          {sessionPanel(false)}
          <div className="pn">
            <TagBar>Session</TagBar>
            <div className="pb">
              <SessionMeta s={s} {...(sum ? { model: sum.model } : {})} />
              <p className="hint rv-gap">The agent can add holds. It cannot remove them. Releasing money, emailing a supplier or changing bank details pauses for your approval.</p>
              {url ? <a className="ui-btn ui-btn-secondary ui-btn-md ui-btn-block rv-gap" href={url} target="_blank" rel="noreferrer">Open in TrueForge</a> : null}
              {waiting > 0 && <Button variant="primary" block className="rv-gap" onClick={() => setTab(null)}>Review {waiting} waiting {waiting === 1 ? 'approval' : 'approvals'}</Button>}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'payouts', label: 'Payouts and emails', count: (payList?.length ?? 0) + outbox.length,
      panel: (
        <Panel>
          <div className="pn">
            <TagBar right={data && <a className="lnk sm1" href={api.fileUrl(id, 'bank_upload.csv')} download>bank_upload.csv</a>}>Payouts</TagBar>
            {payouts.error && !payList
              ? <Banner tone="error" title="Could not load payouts." onRetry={payouts.reload}>{payouts.error}</Banner>
              : <DataTable caption="Payouts" rows={payList ?? []} rowKey={payKey} columns={payCols} loading={!payList} maxHeight={520}
                  onRowActivate={(p) => setPayParam(payKey(p), { push: true })}
                  empty={<EmptyState compact title="Nothing has been paid.">{status === 'rejected' ? 'The release was rejected, so nothing was paid.' : 'Payouts appear here after the release is signed. Held rows are never paid.'}</EmptyState>} />}
          </div>
          <div className="pn">
            <TagBar em={`${outbox.length} sent`}>Supplier emails</TagBar>
            <DataTable caption="Supplier emails" rows={outbox} rowKey={(m) => m.id} columns={mailCols} maxHeight={420}
              onRowActivate={(m) => setMailParam(m.id, { push: true })}
              empty={<EmptyState compact title="No emails sent.">Supplier queries the agent drafts wait for your approval, then show here.</EmptyState>} />
          </div>
        </Panel>
      ),
    },
  ];

  const srcName = sum?.source ? caseName(sum.source) : undefined;
  const cost = sum?.costUsd !== undefined ? usd(sum.costUsd) : s.status === 'done' ? usd(s.cost) : live ? 'Running' : 'Not recorded';
  const model = (s.started?.model ?? sum?.model)?.replace(/^tfgateway\//, '');

  return (
    <>
      <Head crumbs={[['Runs', '/app/runs'], [name]]} title={<>{name} <RunChip s={status} /></>}
        acts={<>{url && <a className="ui-btn ui-btn-secondary ui-btn-md" href={url} target="_blank" rel="noreferrer">Open in TrueForge</a>}<Link className="ui-btn ui-btn-secondary ui-btn-md" to={`/app/audit?run=${encodeURIComponent(id)}`}>Audit trail</Link></>} />
      <div className="rmeta">
        <div><b>Source</b>{srcName ? <Tooltip content={sum!.source}><span className="rv-src" tabIndex={0}>{srcName}</span></Tooltip> : '…'}</div>
        <div><b>Payments</b>{sum?.payments ?? (decisions.length || '…')}</div>
        <div><b>Trigger</b>{sum ? triggerLabel(sum.trigger) : '…'}</div>
        <div><b>Model</b>{model || (sum ? 'Not recorded' : '…')}</div>
        <div><b>Cost</b>{sum || s.status === 'done' ? cost : '…'}</div>
        <div><b>Time</b>{dur(sum?.durationMs)}</div>
        <div><b>Started</b>{sum ? dateTime(sum.startedAt) : '…'}</div>
      </div>
      {s.error && <Banner tone="error" className="rv-banner">{s.error}</Banner>}
      <Tabs label="Run sections" urlParam="tab" tabs={tabs} className="rv-tabs" />

      <Drawer open={!docked && !!picked} onClose={() => setRow(null)} title={picked ? `Evidence, row ${picked.rowId}` : 'Evidence'} width="md">
        {picked && <EvidenceBody d={picked} lk={lk} />}
      </Drawer>
      <Drawer open={!!payOpen} onClose={() => setPayParam(null)} title={payOpen ? `Payout, row ${payOpen.rowId}` : 'Payout'} width="sm">
        {payOpen && <PayoutDetail p={payOpen} />}
      </Drawer>
      <Drawer open={!!mailOpen} onClose={() => setMailParam(null)} title={mailOpen?.subject ?? 'Email'} width="md">
        {mailOpen && (
          <>
            <dl className="kv2 rv-kv">
              <dt>To</dt><dd>{mailOpen.to}</dd>
              {mailOpen.vendorId && <><dt>Vendor</dt><dd>{nameOf(mailOpen.vendorId)}</dd></>}
              {mailOpen.rowId !== undefined && <><dt>Row</dt><dd className="num">{mailOpen.rowId}</dd></>}
              <dt>Sent</dt><dd className="num">{mailOpen.sentAt ? dateTime(mailOpen.sentAt) : 'queued'}</dd>
            </dl>
            <div className="mail">{mailOpen.body}</div>
          </>
        )}
      </Drawer>
    </>
  );
}
