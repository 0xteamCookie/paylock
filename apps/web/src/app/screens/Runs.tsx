import { useMemo } from 'react';
import { pagedApi } from '../../lib/api';
import { dateTime, dur, fmtMoney, sumMoney, usd } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link, navigate } from '../../lib/router';
import type { RunStatus, RunSummary } from '../../lib/types';
import { useAutoRefresh, useSearchParam, useSortParam } from '../../lib/useListState';
import { Badge, Banner, Button, DataTable, EmptyState, Input, Pagination, Select, Skeleton, StatusPill, useUrlState, usePaginatedQuery, type Column } from '../../components';
import { openNewRun } from '../NewRunDialog';
import { Head } from '../ui';
import './lists.css';

const TRIGGER: Record<RunSummary['trigger'], string> = { upload: 'On upload', schedule: 'Payment day', connector: 'Bills ready to pay', manual: 'Started by hand' };
export const triggerLabel = (t: RunSummary['trigger']) => TRIGGER[t] ?? t;

const STATUS_OPTIONS: { value: 'all' | RunStatus; label: string }[] = [
  { value: 'all', label: 'All statuses' }, { value: 'running', label: 'Running' }, { value: 'awaiting_approval', label: 'Awaiting approval' },
  { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }, { value: 'failed', label: 'Failed' }, { value: 'finalised_by_watchdog', label: 'Watchdog finalised' },
];
const TRIGGER_OPTIONS = [{ value: 'all', label: 'All triggers' }, ...Object.entries(TRIGGER).map(([value, label]) => ({ value, label }))];
const SORT_KEYS = ['startedAt', 'name', 'status', 'payments'];
const KPI_RUNS = 200;

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

function Decisions({ c }: { c: RunSummary['counts'] }) {
  const n = c.release + c.adjust + c.hold;
  if (!n) return <span className="dim sm1">In progress</span>;
  return (
    <>
      <div className="ls-dbar" aria-hidden="true">
        <i style={{ width: `${(c.release / n) * 100}%`, background: 'var(--rel)' }} />
        <i style={{ width: `${(c.adjust / n) * 100}%`, background: 'var(--adj)' }} />
        <i style={{ width: `${(c.hold / n) * 100}%`, background: 'var(--hold)' }} />
      </div>
      <div className="ls-dcount">{c.release} release · {c.adjust} adjust · {c.hold} hold</div>
    </>
  );
}

export function Runs() {
  const [status, setStatus] = useUrlState('status');
  const [trigger, setTrigger] = useUrlState('trigger');
  const [q, setQ] = useSearchParam();
  const [qUrl] = useUrlState('q');
  const { sort, onSortChange, param: sortParam } = useSortParam(SORT_KEYS, { key: 'startedAt', dir: 'desc' });

  const list = usePaginatedQuery(
    (cur, signal) => pagedApi.runs(cur, { status: status ?? undefined, trigger: trigger ?? undefined, q: qUrl ?? undefined, sort: sortParam }, signal),
    { pageSize: 50, deps: [status, trigger, qUrl, sortParam], urlParam: 'page' },
  );
  useAutoRefresh(list.reload);

  const kpi = useLoad(async () => {
    const [recent, pending] = await Promise.all([
      pagedApi.runs({ limit: KPI_RUNS }, { sort: '-startedAt' }),
      pagedApi.approvals({ limit: KPI_RUNS }, { status: 'pending' }),
    ]);
    return { recent, pending };
  }, [], 30000);

  const stats = useMemo(() => {
    if (!kpi.data) return null;
    const { recent, pending } = kpi.data;
    const items = recent.items;
    const now = new Date();
    const month = items.filter((r) => { const d = new Date(r.startedAt); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
    const base = month.length ? month : items;
    const capped = (recent.total ?? items.length) > items.length && base.length === items.length;
    const label = capped ? `Last ${items.length} runs` : month.length ? now.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'All runs';
    const costed = base.filter((r) => r.costUsd !== undefined);
    const pendingIds = (pending.total ?? 0) <= pending.items.length ? new Set(pending.items.map((a) => a.runId)) : null;
    return {
      label, runs: base.length, total: recent.total ?? items.length,
      payments: base.reduce((n, r) => n + r.payments, 0), holds: base.reduce((n, r) => n + r.counts.hold, 0),
      held: sumMoney(base.flatMap((r) => r.held)),
      avgCost: costed.length ? costed.reduce((n, r) => n + (r.costUsd ?? 0), 0) / costed.length : null,
      awaiting: pending.total ?? pending.items.length, pendingIds,
    };
  }, [kpi.data]);

  const filtered = !!(status || trigger || qUrl);
  const clear = () => { setStatus(null); setTrigger(null); setQ(''); };

  const columns: Column<RunSummary>[] = [
    { key: 'name', header: 'Run', sortable: true, cell: (r) => (<><Link className="ls-name" to={`/app/runs/${r.id}`} tabIndex={-1}>{r.name}</Link><span className="cell2" title={r.source}>{baseName(r.source)}</span></>) },
    {
      key: 'status', header: 'Status', sortable: true,
      cell: (r) => {
        const expired = r.status === 'awaiting_approval' && !!stats?.pendingIds && !stats.pendingIds.has(r.id);
        return expired
          ? <><Badge tone="warn" dot>Approval expired</Badge><span className="cell2">Start the run again</span></>
          : <StatusPill status={r.status} />;
      },
    },
    { key: 'payments', header: 'Payments', sortable: true, align: 'right', cell: (r) => <span className="num">{r.payments}</span> },
    { key: 'total', header: 'Total', align: 'right', cell: (r) => <span className="num">{r.totals.length ? r.totals.map((m) => <div key={m.currency}>{fmtMoney(m)}</div>) : '–'}</span> },
    { key: 'decisions', header: 'Decisions', cell: (r) => <Decisions c={r.counts} /> },
    { key: 'model', header: 'Model', cell: (r) => r.model || '–' },
    { key: 'cost', header: 'Cost', align: 'right', cell: (r) => <span className="num">{r.costUsd !== undefined ? usd(r.costUsd) : '–'}</span> },
    { key: 'time', header: 'Time', align: 'right', cell: (r) => <span className="num">{dur(r.durationMs)}</span> },
    { key: 'startedAt', header: 'Started', sortable: true, cell: (r) => (<><span className="num">{dateTime(r.startedAt)}</span><span className="cell2">{triggerLabel(r.trigger)}</span></>) },
  ];

  const empty = filtered
    ? <EmptyState compact title="No runs match." action={<Button onClick={clear}>Clear filters</Button>}>Clear the search or pick another status.</EmptyState>
    : <EmptyState compact title="No runs yet." action={<Button variant="primary" onClick={openNewRun}>New run</Button>}>Connect Xero or upload a payment run. Each run shows up here with its decisions and who signed it.</EmptyState>;

  return (
    <>
      <Head crumbs={[['Runs']]} title="Payment runs"
        sub="Every run is checked before money moves. A run starts when bills are marked ready to pay, on payment day, or when you start one."
        acts={<Button variant="primary" onClick={openNewRun}>New run</Button>} />
      {kpi.error && !kpi.data && <Banner tone="error" title="Could not load the totals." onRetry={kpi.reload}>{kpi.error}</Banner>}
      <div className="kpis">
        <div><b>Runs</b>{stats ? <><div className="v">{stats.total}</div><div className="s">{stats.runs === stats.total ? 'All runs' : `All runs. ${stats.label}: ${stats.runs}`}</div></> : <Skeleton lines={2} />}</div>
        <div><b>Payments reviewed</b>{stats ? <><div className="v">{stats.payments}</div><div className="s">{stats.label}: {stats.holds} held</div></> : <Skeleton lines={2} />}</div>
        <div><b>Held</b>{stats ? <><div className="v sm">{stats.held.length ? stats.held.map((m) => <div key={m.currency}>{fmtMoney(m)}</div>) : <span className="dim">none</span>}</div><div className="s">{stats.label}</div></> : <Skeleton lines={2} />}</div>
        <div><b>Awaiting approval</b>{stats ? <><div className="v">{stats.awaiting}</div><div className="s">{stats.awaiting === 1 ? 'request' : 'requests'}, see <Link to="/app/approvals">approvals</Link></div></> : <Skeleton lines={2} />}</div>
        <div><b>Avg cost per run</b>{stats ? <><div className="v">{stats.avgCost !== null ? usd(stats.avgCost) : 'n/a'}</div><div className="s">{stats.avgCost !== null ? `${stats.label}, per run` : 'No cost data'}</div></> : <Skeleton lines={2} />}</div>
      </div>
      <div className="pn">
        <div className="tools">
          <div className="l">
            <Select size="sm" aria-label="Status" value={status ?? 'all'} options={STATUS_OPTIONS} onChange={(v) => setStatus(v === 'all' ? null : v)} />
            <Select size="sm" aria-label="Trigger" value={trigger ?? 'all'} options={TRIGGER_OPTIONS} onChange={(v) => setTrigger(v === 'all' ? null : v)} />
          </div>
          <div className="r"><Input type="search" aria-label="Search runs" placeholder="Search runs" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </div>
        {list.error && !list.items.length
          ? <div className="ls-pad"><Banner tone="error" title="Could not load runs." onRetry={list.reload}>{list.error}</Banner></div>
          : (
            <DataTable caption="Payment runs" columns={columns} rows={list.items} rowKey={(r) => r.id} loading={list.loading}
              sort={sort} onSortChange={onSortChange} onRowActivate={(r) => navigate(`/app/runs/${r.id}`)} empty={empty} />
          )}
        <Pagination {...list.pagination} label="Runs pages" />
      </div>
    </>
  );
}
