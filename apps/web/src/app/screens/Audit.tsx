import { useMemo } from 'react';
import { pagedApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { Link, navigate } from '../../lib/router';
import type { AuditEntry } from '../../lib/types';
import { useAutoRefresh, useRunNames, useSearchParam, useSortParam } from '../../lib/useListState';
import { Banner, Button, DataTable, Drawer, EmptyState, Input, Pagination, Select, useUrlState, usePaginatedQuery, type Column } from '../../components';
import { CopyButton } from '../CopyButton';
import { Head } from '../ui';
import './lists.css';

const ACTOR: Record<string, string> = { agent: 'Agent', code: 'Code', watchdog: 'Watchdog', inbox: 'Inbox', user: 'User', approver: 'Approver' };
const SYSTEM = ['agent', 'code', 'watchdog', 'inbox'];
const isPerson = (a: string) => !SYSTEM.includes(a);
const actorLabel = (a: string) => ACTOR[a] ?? a;

const ACTION: Record<string, string> = {
  run_started: 'Run started', run_finalised: 'Run finalised', decisions_written: 'Decisions written', hold: 'Payment held',
  case_loaded: 'Case loaded', case_reloaded: 'Case reloaded', extraction_recorded: 'Extraction recorded',
  release_payments_first_signature: 'First signature on release', release_payments_approved: 'Release signed', release_payments_denied: 'Release rejected', release_payments_expired: 'Release request expired',
  update_vendor_bank_approved: 'Bank change approved', update_vendor_bank_denied: 'Bank change rejected', vendor_bank_updated: 'Vendor bank updated',
  send_supplier_query_approved: 'Supplier email approved', send_supplier_query_denied: 'Supplier email rejected', supplier_email_sent: 'Supplier email sent',
  payout_queued: 'Payout queued', payout_sent: 'Payout sent', payout_paid: 'Payout paid', payout_failed: 'Payout failed', payout_reversed: 'Payout reversed',
  vendor_flagged: 'Vendor flagged', person_invited: 'Person invited', person_removed: 'Person removed', person_role_changed: 'Role changed', settings_changed: 'Settings changed',
};
const actionLabel = (a: string) => ACTION[a] ?? (a ? a.charAt(0).toUpperCase() + a.slice(1).replace(/_/g, ' ') : '');

const ACTOR_OPTIONS = [{ value: 'all', label: 'All actors' }, ...Object.entries(ACTOR).map(([value, label]) => ({ value, label }))];
const ACTION_OPTIONS = [{ value: 'all', label: 'All actions' }, ...Object.entries(ACTION).map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))];
const SORT_KEYS = ['at', 'actor', 'action'];
const baseKey = (a: AuditEntry) => `${a.at}|${a.actor}|${a.action}|${a.runId ?? ''}|${a.hash ?? ''}`;

export function Audit() {
  const [runId, setRunId] = useUrlState('run');
  const [actor, setActor] = useUrlState('actor');
  const [action, setAction] = useUrlState('action');
  const [from, setFrom] = useUrlState('from');
  const [to, setTo] = useUrlState('to');
  const [q, setQ] = useSearchParam();
  const [qUrl] = useUrlState('q');
  const [open, setOpen] = useUrlState('entry');
  const { sort, onSortChange, param: sortParam } = useSortParam(SORT_KEYS, { key: 'at', dir: 'desc' });
  const runName = useRunNames();

  const list = usePaginatedQuery(
    (cur, signal) => pagedApi.audit(cur, { runId: runId ?? undefined, actor: actor ?? undefined, action: action ?? undefined, from: from ?? undefined, to: to ?? undefined, q: qUrl ?? undefined, sort: sortParam }, signal),
    { pageSize: 50, deps: [runId, actor, action, from, to, qUrl, sortParam], urlParam: 'page' },
  );
  useAutoRefresh(list.reload);

  const filtered = !!(actor || action || from || to || qUrl);
  const clear = () => { setActor(null); setAction(null); setFrom(null); setTo(null); setQ(''); };
  const keys = useMemo(() => {
    const seen = new Map<string, number>();
    const m = new Map<AuditEntry, string>();
    for (const a of list.items) {
      const b = baseKey(a);
      const n = seen.get(b) ?? 0;
      seen.set(b, n + 1);
      m.set(a, n ? `${b}#${n}` : b);
    }
    return m;
  }, [list.items]);
  const keyOf = (a: AuditEntry) => keys.get(a) ?? baseKey(a);
  const current = useMemo(() => list.items.find((a) => keys.get(a) === open), [list.items, keys, open]);

  const columns: Column<AuditEntry>[] = [
    { key: 'at', header: 'Time', sortable: true, cell: (a) => <span className="num">{dateTime(a.at)}</span> },
    { key: 'actor', header: 'Who', sortable: true, cell: (a) => <>{actorLabel(a.actor)}<span className="cell2">{isPerson(a.actor) ? 'Person' : 'System'}</span></> },
    { key: 'action', header: 'Action', sortable: true, cell: (a) => actionLabel(a.action) },
    { key: 'detail', header: 'Detail', truncate: true, width: '32%', cell: (a) => a.detail },
    { key: 'run', header: 'Run', cell: (a) => (a.runId ? <Link to={`/app/runs/${a.runId}`}>{runName(a.runId)}</Link> : <span className="dim">–</span>) },
    { key: 'hash', header: 'Hash', cell: (a) => (a.hash ? <span className="num dim">…{a.hash.slice(-6)}</span> : '') },
  ];

  const empty = filtered || runId
    ? <EmptyState compact title="No events match." action={filtered ? <Button onClick={clear}>Clear filters</Button> : undefined}>Clear the filters or pick another actor or date range.</EmptyState>
    : <EmptyState compact title="No events yet.">Events appear when a run starts.</EmptyState>;

  return (
    <>
      <Head crumbs={runId ? [['Audit', '/app/audit'], [runName(runId)]] : [['Audit']]} title="Audit trail"
        sub="Every run, check, agent action, signature and payout, newest first, with a hash."
        acts={runId ? <Button onClick={() => navigate('/app/audit')}>Show all runs</Button> : undefined} />
      <div className="pn">
        <div className="tools">
          <div className="l">
            <Select size="sm" aria-label="Actor" value={actor ?? 'all'} options={ACTOR_OPTIONS} onChange={(v) => setActor(v === 'all' ? null : v)} />
            <Select size="sm" aria-label="Action" value={action ?? 'all'} options={ACTION_OPTIONS} onChange={(v) => setAction(v === 'all' ? null : v)} />
            <Input className="ls-date" type="date" aria-label="From date" value={from ?? ''} max={to ?? undefined} onChange={(e) => setFrom(e.target.value || null)} />
            <Input className="ls-date" type="date" aria-label="To date" value={to ?? ''} min={from ?? undefined} onChange={(e) => setTo(e.target.value || null)} />
          </div>
          <div className="r"><Input type="search" aria-label="Search events" placeholder="Search detail, action, person" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </div>
        {list.error && !list.items.length
          ? <div className="ls-pad"><Banner tone="error" title="Could not load the audit trail." onRetry={list.reload}>{list.error}</Banner></div>
          : (
            <DataTable caption="Audit trail" columns={columns} rows={list.items} rowKey={keyOf} loading={list.loading}
              sort={sort} onSortChange={onSortChange} onRowActivate={(a) => setOpen(keyOf(a), { push: true })} activeKey={open ?? undefined} empty={empty} />
          )}
        <Pagination {...list.pagination} label="Audit pages" />
      </div>
      <Drawer open={!!current} onClose={() => setOpen(null)} title={current ? actionLabel(current.action) : 'Audit entry'}
        footer={current?.runId && <Link className="ui-btn ui-btn-secondary ui-btn-md" to={`/app/runs/${current.runId}`}>Open run</Link>}>
        {current && (
          <dl className="ls-kv">
            <dt>Time</dt><dd className="num">{dateTime(current.at)}</dd>
            <dt>Who</dt><dd>{actorLabel(current.actor)}<span className="cell2">{isPerson(current.actor) ? 'Person' : 'System'}</span></dd>
            <dt>Action</dt><dd>{actionLabel(current.action)}<span className="cell2">{current.action}</span></dd>
            {current.runId && <><dt>Run</dt><dd><Link to={`/app/runs/${current.runId}`}>{runName(current.runId)}</Link></dd></>}
            <dt>Detail</dt><dd>{current.detail}</dd>
            {current.hash && <><dt>Hash</dt><dd className="ls-hash"><code>{current.hash}</code><CopyButton value={current.hash} label="Copy hash" /></dd></>}
          </dl>
        )}
      </Drawer>
    </>
  );
}
