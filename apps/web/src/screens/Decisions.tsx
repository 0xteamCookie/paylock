import { useEffect, useMemo, useState } from 'react';
import type { CheckHit, PaymentDecision, DecisionKind } from '../../../../packages/core/src/types';
import { money, reasonLabel } from '../lib/format';
import { useRun } from '../lib/store';
import type { ResultPayload } from '../lib/types';
import { DecisionChip, Empty, Page, SeverityChip, SourceChip } from './ui';

function vendorName(r: ResultPayload, id: string): string {
  return r.vendors?.find((v) => v.vendorId === id)?.name ?? id;
}

function Quote({ text }: { text: string }) {
  return text ? <blockquote className="quote"><mark>{text}</mark></blockquote> : null;
}

function HitCard({ h }: { h: CheckHit }) {
  return (
    <li className="hit">
      <div className="hit-head">
        <SeverityChip s={h.severity} />
        <b>{reasonLabel(h.code)}</b>
        <span className="muted mono">{h.check}</span>
        {h.origin === 'agent' && <span className="chip chip-small chip-blue">from agent</span>}
      </div>
      <p className="hit-msg">{h.message}</p>
      {h.sources.map((s, i) => (
        <div key={i} className="hit-src"><SourceChip s={s} /><Quote text={s.quote ?? ''} /></div>
      ))}
    </li>
  );
}

function Drawer({ d, data, onClose }: { d: PaymentDecision; data: ResultPayload; onClose: () => void }) {
  const override = data.overrides.find((o) => o.rowId === d.rowId);
  const pr = data.payments?.find((p) => p.rowId === d.rowId);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="drawer-wrap" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-label="Evidence" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div>
            <div className="muted">Row {d.rowId}</div>
            <h2>{vendorName(data, d.vendorId)}</h2>
            <div className="muted mono">{d.vendorId}{pr ? `  ${pr.invoiceRefs.join(', ')}` : ''}</div>
          </div>
          <button className="btn" onClick={onClose}>Close</button>
        </header>
        <div className="drawer-sum">
          <DecisionChip d={d.decision} />
          <div><span className="muted">Requested</span><b className="num">{money(d.requestedAmount, d.currency)}</b></div>
          <div><span className="muted">Payable</span><b className="num">{money(d.payableAmount, d.currency)}</b></div>
        </div>
        {override && (
          <div className="override">
            <b>The agent proposed {override.proposed}. The code held it.</b>
            <p>{override.reason}</p>
          </div>
        )}
        {d.needsDualApproval && <p className="banner banner-amber">A second approver is needed for this payment.</p>}
        {d.tds && <p className="calc">TDS {d.tds.section}: {d.tds.ratePct}% of {money(d.tds.base, d.currency)} is {money(d.tds.amount, d.currency)}</p>}
        {d.creditNotesApplied?.map((c) => <p key={c.docNo} className="calc">Credit note {c.docNo}: {money(c.amount, d.currency)} taken off</p>)}
        <h3>What the checks found</h3>
        {d.hits.length === 0 ? <p className="muted">Every check passed. Nothing to flag.</p> : <ul className="hits">{d.hits.map((h, i) => <HitCard key={i} h={h} />)}</ul>}
      </aside>
    </div>
  );
}

export function Decisions({ go }: { go: (s: string) => void }) {
  const { run, refreshResult } = useRun();
  const data = run.result;
  const [filter, setFilter] = useState<DecisionKind | 'ALL'>('ALL');
  const [q, setQ] = useState('');
  const [flagged, setFlagged] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.result.decisions.filter((d) => {
      if (filter !== 'ALL' && d.decision !== filter) return false;
      if (flagged && d.flags.length === 0 && !d.needsDualApproval) return false;
      if (!needle) return true;
      const pr = data.payments?.find((p) => p.rowId === d.rowId);
      return `${d.vendorId} ${vendorName(data, d.vendorId)} ${pr?.invoiceRefs.join(' ') ?? ''} ${reasonLabel(d.primaryReason)}`.toLowerCase().includes(needle);
    });
  }, [data, filter, q, flagged]);

  if (!data) {
    return <Page title="Decisions"><Empty>{run.status === 'idle' ? 'No run yet. Start one from New run.' : 'The agent has not proposed decisions yet. They appear here as soon as the checks finish.'}</Empty></Page>;
  }

  const all = data.result.decisions;
  let toRelease = 0, adjusted = 0, saved = 0, held = 0;
  const count = { RELEASE: 0, ADJUST: 0, HOLD: 0 };
  for (const d of all) {
    count[d.decision]++;
    if (d.decision === 'RELEASE') toRelease += d.payableAmount;
    else if (d.decision === 'ADJUST') { adjusted += d.payableAmount; saved += d.requestedAmount - d.payableAmount; }
    else held += d.requestedAmount;
  }
  const overrideRows = data.overrides.map((o) => o.rowId);
  const selected = all.find((d) => d.rowId === open) ?? null;

  return (
    <Page title="Decisions" lead={`${all.length} payments for ${data.result.runDate}. Click a row to see the evidence.`}
      actions={<button className="btn" onClick={() => void refreshResult()}>Refresh</button>}>
      {data.stage === 'provisional' && (
        <div className="banner banner-amber"><div><b>Provisional (code checks only).</b> The agent has not read the documents or emails yet, so unread documents show as held. This updates when the agent finishes.</div></div>
      )}
      {data.finalisedBy === 'watchdog' && (
        <div className="banner banner-amber"><div><b>Finalised by the watchdog.</b> The agent ran out of time. These decisions come from code checks and what the agent had recorded. Documents it did not read are held (C24). Nothing was released.</div></div>
      )}
      <div className="totals">
        <div className="tot tot-green"><span>To release</span><b className="num">{money(toRelease)}</b><small>{count.RELEASE} payments</small></div>
        <div className="tot tot-amber"><span>Adjusted payments</span><b className="num">{money(adjusted)}</b><small>{count.ADJUST} payments, {money(saved)} saved</small></div>
        <div className="tot tot-red"><span>Held exposure</span><b className="num">{money(held)}</b><small>{count.HOLD} payments not paid</small></div>
      </div>

      {data.overrides.length > 0 && (
        <div className="override-list">
          <h2>The code overruled the agent</h2>
          {data.overrides.map((o) => (
            <div key={o.rowId} className="override">
              <b>Row {o.rowId}, {vendorName(data, all.find((d) => d.rowId === o.rowId)?.vendorId ?? '')}: agent proposed {o.proposed}, code held it.</b>
              <p>{o.reason}</p>
              <button className="link" onClick={() => setOpen(o.rowId)}>Show evidence</button>
            </div>
          ))}
        </div>
      )}

      {data.result.runFlags.length > 0 && (
        <div className="banner banner-amber"><div>{data.result.runFlags.map((h, i) => <div key={i}>{h.message}</div>)}</div></div>
      )}

      <div className="filters">
        {(['ALL', 'RELEASE', 'ADJUST', 'HOLD'] as const).map((f) => (
          <button key={f} className={`pill${filter === f ? ' pill-on' : ''}`} onClick={() => setFilter(f)}>
            {f === 'ALL' ? `All ${all.length}` : `${f[0]}${f.slice(1).toLowerCase()} ${count[f]}`}
          </button>
        ))}
        <label className="check"><input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Only rows with flags</label>
        <input className="search" placeholder="Search vendor, invoice or reason" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="table-wrap">
        <table className="table table-click">
          <thead><tr><th>Row</th><th>Vendor</th><th>Invoices</th><th className="r">Requested</th><th className="r">Payable</th><th>Decision</th><th>Main reason</th><th>Flags</th></tr></thead>
          <tbody>
            {rows.map((d) => {
              const pr = data.payments?.find((p) => p.rowId === d.rowId);
              return (
                <tr key={d.rowId} tabIndex={0} onClick={() => setOpen(d.rowId)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(d.rowId); }}>
                  <td className="num">{d.rowId}</td>
                  <td><b>{vendorName(data, d.vendorId)}</b><div className="muted mono">{d.vendorId}</div></td>
                  <td className="mono">{pr?.invoiceRefs.join(', ') ?? ''}</td>
                  <td className="r num">{money(d.requestedAmount, d.currency)}</td>
                  <td className="r num"><b>{money(d.payableAmount, d.currency)}</b></td>
                  <td><DecisionChip d={d.decision} />{overrideRows.includes(d.rowId) && <span className="chip chip-small chip-blue" title="The agent proposed something else">overruled</span>}</td>
                  <td>{reasonLabel(d.primaryReason) || <span className="muted">All checks passed</span>}</td>
                  <td>{d.needsDualApproval && <span className="chip chip-small chip-grey">2 approvers</span>}{d.flags.filter((f) => f !== 'DUAL_APPROVAL').map((f) => <span key={f} className="chip chip-small chip-grey">{reasonLabel(f)}</span>)}</td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8}><Empty>No rows match these filters.</Empty></td></tr>}
          </tbody>
        </table>
      </div>

      {data.rejectedFindings.length > 0 && (
        <details className="card">
          <summary>{data.rejectedFindings.length} agent finding ignored by the gate</summary>
          {data.rejectedFindings.map((r, i) => <p key={i}><b>{r.finding.summary}</b> {r.reason}</p>)}
        </details>
      )}
      <p className="muted"><button className="link" onClick={() => go('approvals')}>Go to approvals</button></p>
      {selected && <Drawer d={selected} data={data} onClose={() => setOpen(null)} />}
    </Page>
  );
}
