import { useMemo } from 'react';
import { Badge, Banner, Button, DataTable, Drawer, EmptyState, Input, Pagination, Select, Skeleton, Tooltip, cursorQuery, useUrlState, usePaginatedQuery, type BadgeTone, type Column, type SortState } from '../../components';
import { api, pagedRaw } from '../../lib/api';
import { dateOnly, dateTime, fmtMoney } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import type { Vendor, VendorFlag, WorkspacePayout } from '../../lib/types';
import { Head } from '../ui';
import { useUrlSearch } from './listFilters';
import './listScreens.css';

const FLAG: Record<VendorFlag['code'], [string, BadgeTone, string]> = {
  BANK_CHANGE_REQUESTED: ['Bank change requested', 'danger', 'The vendor asked to change bank details. Payments are held until the change is confirmed on a number already on file.'],
  LOOKALIKE_SENDER: ['Lookalike sender', 'danger', 'An email about this vendor came from a domain that looks like theirs but is not.'],
  SHARED_ACCOUNT: ['Shared account', 'danger', 'Another vendor uses the same bank account.'],
  NEW_VENDOR: ['New vendor', 'warn', 'Added recently. New vendors are held above the new vendor limit.'],
  BANK_UNVERIFIED: ['Unverified bank', 'warn', 'The bank details have not been confirmed by a call-back.'],
};

function FlagTag({ f }: { f: VendorFlag }) {
  const [label, tone, why] = FLAG[f.code] ?? [f.code, 'neutral' as BadgeTone, f.detail];
  return (
    <Tooltip content={why}>
      <button type="button" className="ls-flagbtn" aria-label={`${label}. ${why}`}><Badge tone={tone}>{label}</Badge></button>
    </Tooltip>
  );
}

const FILTER = [{ value: 'all', label: 'All vendors' }, { value: 'flagged', label: 'Flagged only' }];

function VendorPayouts({ vendorId }: { vendorId: string }) {
  const q = usePaginatedQuery<WorkspacePayout>((p, signal) => pagedRaw.payouts(cursorQuery(p, { vendorId }), signal), { pageSize: 5, deps: [vendorId] });
  const cols: Column<WorkspacePayout>[] = [
    { key: 'when', header: 'Updated', cell: (r) => <span className="num">{dateTime(r.updatedAt)}</span> },
    { key: 'amt', header: 'Amount', cell: (r) => <span className="num">{fmtMoney(r.amount)}</span>, align: 'right' },
    { key: 'st', header: 'Status', cell: (r) => r.status },
    { key: 'run', header: 'Run', cell: (r) => <Link className="ls-link" to={`/app/runs/${r.runId}`}>Open</Link> },
  ];
  if (q.error) return <Banner tone="error" title="Could not load payouts." onRetry={q.reload}>{q.error}</Banner>;
  return (
    <>
      <DataTable caption="Recent payouts" columns={cols} rows={q.items} rowKey={(r) => `${r.runId}:${r.rowId}`} loading={q.loading}
        empty={<EmptyState compact title="No payouts yet">Nothing has been paid to this vendor.</EmptyState>} />
      {(q.hasNext || q.hasPrev) && <div className="ls-pager"><Pagination {...q.pagination} onPageSizeChange={undefined} label="Payouts" /></div>}
    </>
  );
}

function VendorDrawer({ id, listed, onClose }: { id: string | null; listed: Vendor | undefined; onClose(): void }) {
  const fetched = useLoad(() => (id && !listed ? pagedRaw.vendor(id) : Promise.resolve(null)), [id, !!listed]);
  const v = listed ?? fetched.data ?? undefined;
  const loading = !!id && !v && fetched.loading;
  return (
    <Drawer open={id !== null} onClose={onClose} title={v?.name ?? 'Vendor'} description={v ? [v.id, v.country, v.currency].filter(Boolean).join(' · ') : undefined} width="md">
      {loading ? <Skeleton lines={6} /> : fetched.error && !v ? (
        <Banner tone="error" title="Could not load this vendor." onRetry={fetched.reload}>{fetched.error}</Banner>
      ) : !v ? (
        <EmptyState compact title="Vendor not found">It may have been removed from the vendor master.</EmptyState>
      ) : (
        <>
          <div className="ls-sec">
            <h4>Flags</h4>
            {v.flags.length ? v.flags.map((f) => (
              <div key={f.code} className="ls-flagrow">
                <span><FlagTag f={f} /></span>
                <span className="ls-wrap">{f.detail}</span>
                <span className="ls-meta">Since {dateOnly(f.since)}, from {f.source}</span>
              </div>
            )) : <p className="hint">No flags.</p>}
          </div>
          <div className="ls-sec">
            <h4>Bank</h4>
            <dl className="kv2">
              <dt>Account</dt><dd className="num">{v.bankMasked ?? 'not on file'}</dd>
              <dt>Verified</dt><dd>{v.bankVerifiedOn ? dateOnly(v.bankVerifiedOn) : 'not verified'}</dd>
            </dl>
            <p className="hint ls-note">Only the last digits are shown. A change is accepted after a call-back to a number already on file.</p>
          </div>
          <div className="ls-sec">
            <h4>Contact</h4>
            <dl className="kv2">
              <dt>Email</dt><dd className="ls-wrap">{v.email ?? 'none'}</dd>
              <dt>Created</dt><dd>{v.createdOn ? dateOnly(v.createdOn) : 'unknown'}</dd>
              <dt>Last paid</dt><dd>{v.lastPaid ? dateTime(v.lastPaid) : 'never'}</dd>
            </dl>
          </div>
          <div className="ls-sec">
            <h4>Recent payouts</h4>
            <VendorPayouts vendorId={v.id} />
          </div>
          <p className="hint ls-note"><Link className="ls-link" to={`/app/inbox?q=${encodeURIComponent(v.id)}`}>Search the inbox for this vendor</Link></p>
        </>
      )}
    </Drawer>
  );
}

export function Vendors() {
  const [text, setText, q] = useUrlSearch();
  const [flagged, setFlagged] = useUrlState('flagged');
  const [sortParam, setSortParam] = useUrlState('sort');
  const [sel, setSel] = useUrlState('vendor');
  const onlyFlagged = flagged === '1';
  const sort: SortState | null = sortParam ? { key: sortParam.replace(/^-/, ''), dir: sortParam.startsWith('-') ? 'desc' : 'asc' } : null;
  const list = usePaginatedQuery<Vendor>((p, signal) => pagedRaw.vendors(cursorQuery(p, { q, flagged: onlyFlagged ? 1 : undefined, sort: sortParam ?? undefined }), signal), { pageSize: 50, deps: [q, onlyFlagged, sortParam], urlParam: 'page' });
  const filtered = q !== '' || onlyFlagged;
  const columns = useMemo<Column<Vendor>[]>(() => [
    { key: 'id', header: 'ID', cell: (v) => <span className="num ui-dim">{v.id}</span>, width: 90 },
    { key: 'name', header: 'Vendor', sortable: true, cell: (v) => <>{v.name}<span className="cell2">{v.email?.replace(/^.*@/, '')}</span></> },
    { key: 'country', header: 'Country', cell: (v) => v.country ?? '' },
    { key: 'currency', header: 'Currency', cell: (v) => v.currency ?? '' },
    { key: 'bank', header: 'Bank', cell: (v) => <span className="num">{v.bankMasked ?? ''}</span> },
    { key: 'verified', header: 'Verified', cell: (v) => <span className="num">{v.bankVerifiedOn ? dateOnly(v.bankVerifiedOn) : 'none'}</span> },
    { key: 'lastPaid', header: 'Last paid', sortable: true, cell: (v) => <span className="num">{v.lastPaid ? dateOnly(v.lastPaid) : 'never'}</span> },
    { key: 'flags', header: 'Flags', cell: (v) => v.flags.length ? <div className="ls-flags">{v.flags.map((f) => <FlagTag key={f.code} f={f} />)}</div> : <span className="ui-dim">none</span> },
  ], []);
  const clear = () => { setText(''); setFlagged(null); };

  return (
    <>
      <Head crumbs={[['Vendors']]} title="Vendors" sub="The vendor master from your accounting system, with watch flags. Flags update when a run or a forwarded email changes what we know." />
      <div className="pn">
        <div className="ls-tools">
          <div className="ls-search"><Input type="search" aria-label="Search vendors" placeholder="Search name or ID" value={text} onChange={(e) => setText(e.target.value)} /></div>
          <Select aria-label="Show" size="md" options={FILTER} value={onlyFlagged ? 'flagged' : 'all'} onChange={(v) => setFlagged(v === 'flagged' ? '1' : null)} />
        </div>
        {list.error && !list.items.length ? (
          <div className="ls-err"><Banner tone="error" title="Could not load vendors." onRetry={list.reload}>{list.error}</Banner></div>
        ) : (
          <>
            <DataTable caption="Vendors" columns={columns} rows={list.items} rowKey={(v) => v.id} loading={list.loading} activeKey={sel ?? undefined}
              sort={sort} onSortChange={(s) => setSortParam(s ? `${s.dir === 'desc' ? '-' : ''}${s.key}` : null)}
              onRowActivate={(v) => setSel(v.id, { push: true })}
              empty={filtered
                ? <EmptyState title="No vendors match." action={<Button onClick={clear}>Clear filters</Button>}>Clear the search or show all vendors.</EmptyState>
                : <EmptyState title="No vendors yet.">Vendors appear once the accounting system is connected or a run has read a vendor master.</EmptyState>} />
            <div className="ls-pager"><Pagination {...list.pagination} label="Vendors" /></div>
          </>
        )}
      </div>
      <VendorDrawer id={sel} listed={list.items.find((v) => v.id === sel)} onClose={() => setSel(null)} />
    </>
  );
}
