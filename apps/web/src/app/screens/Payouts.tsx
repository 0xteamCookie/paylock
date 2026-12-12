import { useState } from 'react';
import { api } from '../../lib/api';
import { dateTime, money, moneyList } from '../../lib/format';
import { railLabel } from '../../lib/labels';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import type { Payout } from '../../lib/types';
import { Empty, Head, LoadError, Seg, Skeleton, St } from '../ui';

const STC: Record<Payout['status'], string> = { queued: 'aw', sent: 'wt', paid: 'ok', failed: 'no', reversed: 'no' };
type F = 'all' | Payout['status'];

export function Payouts() {
  const payouts = useLoad(() => api.listPayouts(), [], 8000);
  const runs = useLoad(() => api.listRuns(), []);
  const [st, setSt] = useState<F>('all');
  const [rail, setRail] = useState('all');
  const all = payouts.data ?? [];
  const rails = [...new Set(all.map((p) => p.rail))];
  const list = all.filter((p) => (st === 'all' || p.status === st) && (rail === 'all' || p.rail === rail));
  const runName = (id: string) => runs.data?.find((r) => r.id === id)?.name ?? id;

  return (
    <>
      <Head crumbs={[['Payouts']]} title="Payouts" sub="Every payment sent after a signed release, with the rail's reference. The status goes back to the accounting system. Held rows are never here." />
      {payouts.error && !payouts.data ? <LoadError error={payouts.error} retry={payouts.reload} /> : (
        <div className="pn">
          <div className="tools">
            <div className="l"><Seg label="Status" value={st} onChange={setSt} options={[['all', 'All'], ['queued', 'Queued'], ['sent', 'Sent'], ['paid', 'Paid'], ['failed', 'Failed']]} /></div>
            <div className="r">
              <label className="sr" htmlFor="prl">Rail</label>
              <select id="prl" className="sel" value={rail} onChange={(e) => setRail(e.target.value)}>
                <option value="all">All rails</option>
                {rails.map((r) => <option key={r} value={r}>{railLabel(r)}</option>)}
              </select>
            </div>
          </div>
          <div className="tw">
            {!payouts.data ? <Skeleton lines={5} /> : list.length === 0 ? (
              <Empty title={all.length ? 'No payouts match.' : 'No payouts yet.'}>{all.length ? 'Pick another status or rail.' : 'Payouts appear here after a release is signed.'}</Empty>
            ) : (
              <table className="t" style={{ minWidth: 960 }}>
                <thead><tr><th>Reference</th><th>Run</th><th>Vendor</th><th>Rail</th><th className="r">Amount</th><th>Status</th><th>Updated</th></tr></thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={`${p.runId}${p.rowId}${p.reference}`}>
                      <td className="num">{p.reference}{p.providerId && <span className="cell2">{p.providerId}</span>}</td>
                      <td><Link to={`/app/runs/${p.runId}`}>{runName(p.runId)}</Link><span className="cell2">row {p.rowId}</span></td>
                      <td className="nm">{p.vendorName}{p.reason && <span className="cell2" style={{ color: '#a8200e' }}>{p.reason}</span>}</td>
                      <td>{railLabel(p.rail)}</td>
                      <td className="r num">{money(p.amount.amount, p.amount.currency)}</td>
                      <td><St k={STC[p.status]}>{p.status}</St></td>
                      <td className="num">{dateTime(p.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {list.length > 0 && <p className="hint pb" style={{ marginTop: 0 }}>{list.length} payments, {moneyList(list.map((p) => p.amount))}.</p>}
        </div>
      )}
    </>
  );
}
