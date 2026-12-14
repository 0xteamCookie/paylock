import { useState } from 'react';
import { api } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link, navigate } from '../../lib/router';
import { Empty, Head, LoadError, Search, Seg, Skeleton } from '../ui';

type F = 'all' | 'people' | 'agent' | 'code' | 'inbox' | 'watchdog';
const ACTOR: Record<string, string> = { agent: 'Agent', code: 'Code', watchdog: 'Watchdog', inbox: 'Inbox', user: 'User', approver: 'Approver' };
const isPerson = (a: string) => !['agent', 'code', 'watchdog', 'inbox'].includes(a);

export function Audit() {
  const runId = new URLSearchParams(location.search).get('run') ?? undefined;
  const audit = useLoad(() => api.listAudit(runId ? { runId } : {}), [runId], 15000);
  const runs = useLoad(() => api.listRuns(), []);
  const [f, setF] = useState<F>('all');
  const [q, setQ] = useState('');
  const all = audit.data ?? [];
  const runName = (id: string) => runs.data?.find((r) => r.id === id)?.name ?? id;
  const needle = q.trim().toLowerCase();
  const list = all.filter((a) => (f === 'all' || (f === 'people' ? isPerson(a.actor) : a.actor === f))
    && (!needle || `${a.actor} ${a.action} ${a.detail} ${a.runId ? runName(a.runId) : ''}`.toLowerCase().includes(needle)));

  return (
    <>
      <Head crumbs={runId ? [['Audit', '/app/audit'], [runName(runId)]] : [['Audit']]} title="Audit trail"
        sub="Every run, check, agent action, signature and payout, newest first, with a hash." acts={runId ? <button className="b" onClick={() => navigate('/app/audit')}>Show all runs</button> : undefined} />
      {audit.error && !audit.data ? <LoadError error={audit.error} retry={audit.reload} /> : (
        <div className="pn">
          <div className="tools">
            <div className="l"><Seg label="Actor" value={f} onChange={setF} options={[['all', 'All'], ['people', 'People'], ['agent', 'Agent'], ['code', 'Code'], ['inbox', 'Inbox'], ['watchdog', 'Watchdog']]} /></div>
            <div className="r"><Search value={q} onChange={setQ} placeholder="Search run, person, action" /></div>
          </div>
          <div className="tw">
            {!audit.data ? <Skeleton lines={8} /> : list.length === 0 ? (
              <Empty title={all.length ? 'No events match.' : 'No events yet.'} {...(all.length ? { action: <button className="b" onClick={() => { setF('all'); setQ(''); }}>Clear filters</button> } : {})}>{all.length ? 'Clear the search or pick another actor.' : 'Events appear when a run starts.'}</Empty>
            ) : (
              <table className="t" style={{ minWidth: 860 }}>
                <thead><tr><th>Time</th><th>Who</th><th>Action</th><th>Detail</th><th>Hash</th></tr></thead>
                <tbody>
                  {list.map((a, i) => (
                    <tr key={`${a.at}${i}`}>
                      <td className="num">{dateTime(a.at)}</td>
                      <td>{ACTOR[a.actor] ?? a.actor}<span className="cell2">{isPerson(a.actor) ? 'Person' : 'System'}</span></td>
                      <td>{a.action}</td>
                      <td>{a.detail}{a.runId && !runId && <span className="cell2"><Link to={`/app/runs/${a.runId}`}>{runName(a.runId)}</Link></span>}</td>
                      <td className="num dim">{a.hash ? `…${a.hash.slice(-6)}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </>
  );
}
