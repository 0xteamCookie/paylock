import { useMemo } from 'react';
import { pagedApi } from '../../lib/api';
import { dateTime, money, moneyList } from '../../lib/format';
import { RAIL_LABEL, railLabel } from '../../lib/labels';
import { Link } from '../../lib/router';
import type { Payout, WorkspacePayout } from '../../lib/types';
import { useAutoRefresh, useRunNames, useSearchParam, useSortParam } from '../../lib/useListState';
import { Badge, Banner, Button, DataTable, Drawer, EmptyState, Input, Pagination, Select, useUrlState, usePaginatedQuery, type BadgeTone, type Column } from '../../components';
import { CopyButton } from '../CopyButton';
import { Head } from '../ui';
import './lists.css';

const TONE: Record<Payout['status'], BadgeTone> = { queued: 'cobalt', sent: 'warn', paid: 'success', failed: 'danger', reversed: 'muted' };
const STATUS_LABEL: Record<Payout['status'], string> = { queued: 'Queued', sent: 'Sent', paid: 'Paid', failed: 'Failed', reversed: 'Reversed' };
const STATUS_OPTIONS = [{ value: 'all', label: 'All statuses' }, ...Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))];
const RAIL_OPTIONS = [{ value: 'all', label: 'All rails' }, ...Object.keys(RAIL_LABEL).map((value) => ({ value, label: railLabel(value) }))];
const SORT_KEYS = ['updatedAt', 'vendorName', 'status', 'rowId'];
const keyOf = (p: WorkspacePayout) => `${p.runId}:${p.rowId}:${p.reference}`;

export function Payouts() {
  const [status, setStatus] = useUrlState('status');
  const [rail, setRail] = useUrlState('rail');
  const [q, setQ] = useSearchParam();
  const [qUrl] = useUrlState('q');
  const [open, setOpen] = useUrlState('payout');
  const { sort, onSortChange, param: sortParam } = useSortParam(SORT_KEYS, { key: 'updatedAt', dir: 'desc' });
  const runName = useRunNames();

  const list = usePaginatedQuery(
    (cur, signal) => pagedApi.payouts(cur, { status: status ?? undefined, rail: rail ?? undefined, q: qUrl ?? undefined, sort: sortParam }, signal),
    { pageSize: 50, deps: [status, rail, qUrl, sortParam], urlParam: 'page' },
  );
  useAutoRefresh(list.reload);

  const filtered = !!(status || rail || qUrl);
  const clear = () => { setStatus(null); setRail(null); setQ(''); };
  const current = useMemo(() => list.items.find((p) => keyOf(p) === open), [list.items, open]);

  const columns: Column<WorkspacePayout>[] = [
    { key: 'reference', header: 'Reference', cell: (p) => <><span className="num">{p.reference}</span>{p.providerId && <span className="cell2">{p.providerId}</span>}</> },
    { key: 'run', header: 'Run', cell: (p) => <><Link to={`/app/runs/${p.runId}`}>{runName(p.runId)}</Link><span className="cell2">Row {p.rowId}</span></> },
    { key: 'vendorName', header: 'Vendor', sortable: true, cell: (p) => <>{p.vendorName}{p.reason && <span className="cell2 ls-reason">{p.reason}</span>}</> },
    { key: 'rail', header: 'Rail', cell: (p) => railLabel(p.rail) },
    { key: 'amount', header: 'Amount', align: 'right', cell: (p) => <span className="num">{money(p.amount.amount, p.amount.currency)}</span> },
    { key: 'status', header: 'Status', sortable: true, cell: (p) => <Badge tone={TONE[p.status]} dot>{STATUS_LABEL[p.status]}</Badge> },
    { key: 'updatedAt', header: 'Updated', sortable: true, cell: (p) => <span className="num">{dateTime(p.updatedAt)}</span> },
  ];

  const empty = filtered
    ? <EmptyState compact title="No payouts match." action={<Button onClick={clear}>Clear filters</Button>}>Pick another status or rail, or clear the search.</EmptyState>
    : <EmptyState compact title="No payouts yet.">Payouts appear here after a release is signed.</EmptyState>;

  return (
    <>
      <Head crumbs={[['Payouts']]} title="Payouts" sub="Every payment sent after a signed release, with the rail's reference. The status goes back to the accounting system. Held rows are never here." />
      <div className="pn">
        <div className="tools">
          <div className="l">
            <Select size="sm" aria-label="Status" value={status ?? 'all'} options={STATUS_OPTIONS} onChange={(v) => setStatus(v === 'all' ? null : v)} />
            <Select size="sm" aria-label="Rail" value={rail ?? 'all'} options={RAIL_OPTIONS} onChange={(v) => setRail(v === 'all' ? null : v)} />
          </div>
          <div className="r"><Input type="search" aria-label="Search vendor" placeholder="Search vendor" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </div>
        {list.error && !list.items.length
          ? <div className="ls-pad"><Banner tone="error" title="Could not load payouts." onRetry={list.reload}>{list.error}</Banner></div>
          : (
            <DataTable caption="Payouts" columns={columns} rows={list.items} rowKey={keyOf} loading={list.loading}
              sort={sort} onSortChange={onSortChange} onRowActivate={(p) => setOpen(keyOf(p), { push: true })} activeKey={open ?? undefined} empty={empty} />
          )}
        {list.items.length > 0 && <p className="hint ls-note">{list.total ?? list.items.length} payments. On this page: {moneyList(list.items.map((p) => p.amount))}.</p>}
        <Pagination {...list.pagination} label="Payout pages" />
      </div>
      <Drawer open={!!current} onClose={() => setOpen(null)} title={current ? `Payout ${current.reference}` : 'Payout'}
        footer={current && <Link className="ui-btn ui-btn-secondary ui-btn-md" to={`/app/runs/${current.runId}`}>Open run</Link>}>
        {current && (
          <dl className="ls-kv">
            <dt>Status</dt><dd><Badge tone={TONE[current.status]} dot>{STATUS_LABEL[current.status]}</Badge></dd>
            <dt>Amount</dt><dd className="num">{money(current.amount.amount, current.amount.currency)}</dd>
            <dt>Vendor</dt><dd>{current.vendorName}<span className="cell2">{current.vendorId}</span></dd>
            <dt>Rail</dt><dd>{railLabel(current.rail)}</dd>
            <dt>Reference</dt><dd className="ls-hash"><code>{current.reference}</code><CopyButton value={current.reference} label="Copy reference" /></dd>
            {current.providerId && <><dt>Provider ID</dt><dd className="ls-hash"><code>{current.providerId}</code><CopyButton value={current.providerId} label="Copy provider ID" /></dd></>}
            <dt>Run</dt><dd><Link to={`/app/runs/${current.runId}`}>{runName(current.runId)}</Link><span className="cell2">Payment row {current.rowId}</span></dd>
            {current.reason && <><dt>Reason</dt><dd className="ls-reason">{current.reason}</dd></>}
            <dt>Updated</dt><dd className="num">{dateTime(current.updatedAt)}</dd>
          </dl>
        )}
      </Drawer>
    </>
  );
}
