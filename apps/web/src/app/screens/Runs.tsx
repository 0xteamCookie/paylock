import { useState } from 'react';
import { api } from '../../lib/api';
import { dateTime, dur, moneyList, sumMoney, usd, fmtMoney } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link, navigate } from '../../lib/router';
import type { RunSummary } from '../../lib/types';
import { DBar, Empty, Head, LoadError, RunChip, Search, Seg, Skeleton } from '../ui';

const TRIGGER: Record<RunSummary['trigger'], string> = { upload: 'On upload', schedule: 'Payment day', connector: 'Bills ready to pay', manual: 'Started by hand' };
export const triggerLabel = (t: RunSummary['trigger']) => TRIGGER[t] ?? t;

type Filter = 'all' | 'awaiting' | 'approved' | 'rejected';
const inFilter = (r: RunSummary, f: Filter) =>
  f === 'all' || (f === 'awaiting' ? r.status === 'awaiting_approval' || r.status === 'running' : f === 'approved' ? r.status === 'approved' : r.status === 'rejected' || r.status === 'failed');

export function Runs() {
  const runs = useLoad(() => api.listRuns(), [], 10000);
  const [f, setF] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const all = runs.data ?? [];

  const now = new Date();
  const month = all.filter((r) => { const d = new Date(r.startedAt); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
  const kpiBase = month.length ? month : all;
  const kpiLabel = month.length ? now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'all runs';
  const costed = kpiBase.filter((r) => r.costUsd !== undefined);
  const awaiting = all.filter((r) => r.status === 'awaiting_approval').length;
  const held = sumMoney(kpiBase.flatMap((r) => r.held));

  const needle = q.trim().toLowerCase();
  const list = all.filter((r) => inFilter(r, f) && (!needle || `${r.name} ${r.source} ${r.model} ${r.id}`.toLowerCase().includes(needle)));

  return (
    <>
      <Head crumbs={[['Runs']]} title="Payment runs"
        sub="Every run is checked before money moves. A run starts when bills are marked ready to pay, on payment day, or when you start one."
        acts={<Link className="b pri" to="/app/new">New run</Link>} />
      {runs.error && !runs.data ? <LoadError error={runs.error} retry={runs.reload} /> : (
        <>
          <div className="kpis">
            <div><b>Runs</b><div className="v">{kpiBase.length}</div><div className="s">{kpiLabel}</div></div>
            <div><b>Payments reviewed</b><div className="v">{kpiBase.reduce((n, r) => n + r.payments, 0)}</div><div className="s">{kpiBase.reduce((n, r) => n + r.counts.hold, 0)} held</div></div>
            <div><b>Held</b><div className="v sm">{held.length ? held.map((m) => <div key={m.currency}>{fmtMoney(m)}</div>) : <span className="dim">none</span>}</div></div>
            <div><b>Awaiting approval</b><div className="v">{awaiting}</div><div className="s">{awaiting === 1 ? 'run' : 'runs'}, see <Link to="/app/approvals">approvals</Link></div></div>
            <div><b>Avg cost per run</b><div className="v">{costed.length ? usd(costed.reduce((n, r) => n + (r.costUsd ?? 0), 0) / costed.length) : '…'}</div><div className="s">{kpiLabel}</div></div>
          </div>
          <div className="pn">
            <div className="tools">
              <div className="l"><Seg label="Status" value={f} onChange={setF} options={[['all', 'All'], ['awaiting', 'Awaiting'], ['approved', 'Approved'], ['rejected', 'Rejected']]} /></div>
              <div className="r"><Search value={q} onChange={setQ} placeholder="Search runs" /></div>
            </div>
            <div className="tw">
              {!runs.data ? <Skeleton lines={5} /> : list.length === 0 ? (
                all.length === 0
                  ? <Empty title="No runs yet." action={<Link className="b pri" to="/app/new">Connect Xero or upload a payment run</Link>}>Connect Xero or upload a payment run. Each run shows up here with its decisions and who signed it.</Empty>
                  : <Empty title="No runs match." action={<button className="b" onClick={() => { setF('all'); setQ(''); }}>Clear filters</button>}>Clear the search or pick another status.</Empty>
              ) : (
                <table className="t" style={{ minWidth: 1000 }}>
                  <thead><tr><th>Run</th><th>Status</th><th className="r">Payments</th><th className="r">Total</th><th>Decisions</th><th>Model</th><th className="r">Cost</th><th className="r">Time</th><th>Started</th></tr></thead>
                  <tbody>
                    {list.map((r) => (
                      <tr key={r.id} className="rk" tabIndex={0} onClick={() => navigate(`/app/runs/${r.id}`)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/app/runs/${r.id}`); } }}>
                        <td className="nm"><Link className="strong" to={`/app/runs/${r.id}`} style={{ textDecoration: 'none' }} tabIndex={-1}>{r.name}</Link><span className="cell2">{r.source}</span></td>
                        <td><RunChip s={r.status} /></td>
                        <td className="r num">{r.payments}</td>
                        <td className="r num">{moneyList(r.totals, '\n').split('\n').map((s) => <div key={s}>{s}</div>)}</td>
                        <td>{r.counts.release + r.counts.adjust + r.counts.hold > 0 ? <DBar c={r.counts} /> : <span className="dim sm1">In progress</span>}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{r.model}</td>
                        <td className="r num">{r.costUsd !== undefined ? usd(r.costUsd) : '…'}</td>
                        <td className="r num">{dur(r.durationMs)}</td>
                        <td><span className="num">{dateTime(r.startedAt)}</span><span className="cell2">{triggerLabel(r.trigger)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}
