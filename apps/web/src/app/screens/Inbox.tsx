import { Badge, Banner, Button, DataTable, Drawer, EmptyState, Input, Pagination, Select, Skeleton, cursorQuery, useUrlState, usePaginatedQuery, type Column, type SortState } from '../../components';
import { pagedRaw } from '../../lib/api';
import { dateTime, signalLabel } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import type { InboxItem } from '../../lib/types';
import { Head, Marked } from '../ui';
import { useUrlSearch } from './listFilters';
import './listScreens.css';

const RISKY = new Set(['LOOKALIKE_DOMAIN', 'REPLY_TO_MISMATCH', 'AUTH_FAIL', 'AGENT_INSTRUCTION', 'BANK_CHANGE_LANGUAGE']);
const addr = (s: string) => /<([^>]+)>/.exec(s)?.[1] ?? s;
const FILTER = [{ value: 'all', label: 'All messages' }, { value: 'flagged', label: 'Vendor flagged only' }];

const Signals = ({ list }: { list: string[] }) => list.length
  ? <div className="ls-flags">{list.map((s) => <Badge key={s} tone={RISKY.has(s) ? 'danger' : 'warn'}>{signalLabel(s)}</Badge>)}</div>
  : <span className="ui-dim">none</span>;

function MessageDrawer({ id, listed, onClose }: { id: string | null; listed: InboxItem | undefined; onClose(): void }) {
  const fetched = useLoad(() => (id && !listed ? pagedRaw.inboxItem(id) : Promise.resolve(null)), [id, !!listed]);
  const m = listed ?? fetched.data ?? undefined;
  const vendor = useLoad(() => (m?.vendorId ? pagedRaw.vendor(m.vendorId).catch(() => null) : Promise.resolve(null)), [m?.vendorId]);
  const loading = !!id && !m && fetched.loading;
  const marks = m ? [m.signals.some((s) => s === 'LOOKALIKE_DOMAIN' || s === 'DOMAIN_MISMATCH' || s === 'AUTH_FAIL') ? addr(m.from) : '', m.replyTo && m.signals.includes('REPLY_TO_MISMATCH') ? addr(m.replyTo) : ''].filter(Boolean) : [];
  return (
    <Drawer open={id !== null} onClose={onClose} title={m?.subject ?? 'Message'} description={m ? dateTime(m.receivedAt) : undefined} width="lg">
      {loading ? <Skeleton lines={6} /> : fetched.error && !m ? (
        <Banner tone="error" title="Could not load this message." onRetry={fetched.reload}>{fetched.error}</Banner>
      ) : !m ? (
        <EmptyState compact title="Message not found">It may have been removed from the inbox.</EmptyState>
      ) : (
        <>
          {m.action === 'vendor_flagged' && (
            <div className="ls-alert" role="note">
              <b>Vendor flagged.</b> {vendor.data?.name ?? 'The vendor'} is on watch. The next run holds any payment to it until the bank change is confirmed on the phone number already on file.
              {m.vendorId && <div className="ls-act"><Link className="ui-btn ui-btn-secondary ui-btn-sm" to={`/app/vendors?vendor=${encodeURIComponent(m.vendorId)}`}>Open vendor</Link></div>}
            </div>
          )}
          <div className="ls-sec">
            <h4>Risk signals</h4>
            {m.signals.length ? <div className="ls-sig">{m.signals.map((s) => <Badge key={s} tone={RISKY.has(s) ? 'danger' : 'warn'}>{signalLabel(s)}</Badge>)}</div> : <p className="hint">No risk signals.</p>}
          </div>
          <div className="ls-sec">
            <h4>Message</h4>
            <div className="ls-mail">
              <span className="ls-hd"><Marked text={`From: ${m.from}${m.replyTo ? `\nReply-To: ${m.replyTo}` : ''}`} marks={marks} />{`\nSubject: ${m.subject}`}</span>
              {'\n\n'}{m.excerpt}
            </div>
            <p className="hint ls-note">Checked by code when it arrived: sender, Reply-To, SPF and DMARC, and the wording. Text inside an email is treated as data, never as an instruction.</p>
          </div>
        </>
      )}
    </Drawer>
  );
}

export function Inbox() {
  const [text, setText, q] = useUrlSearch();
  const [flagged, setFlagged] = useUrlState('flagged');
  const [sortParam, setSortParam] = useUrlState('sort');
  const [sel, setSel] = useUrlState('msg');
  const [vendorId, setVendorId] = useUrlState('vendorId');
  const onlyFlagged = flagged === '1';
  const sort: SortState | null = sortParam ? { key: sortParam.replace(/^-/, ''), dir: sortParam.startsWith('-') ? 'desc' : 'asc' } : null;
  const list = usePaginatedQuery<InboxItem>((p, signal) => pagedRaw.inbox(cursorQuery(p, { q, vendorId: vendorId ?? undefined, flagged: onlyFlagged ? 1 : undefined, sort: sortParam ?? undefined }), signal), { pageSize: 50, deps: [q, vendorId, onlyFlagged, sortParam], urlParam: 'page' });
  const filtered = q !== '' || onlyFlagged || vendorId !== null;
  const columns: Column<InboxItem>[] = [
    { key: 'receivedAt', header: 'Received', sortable: true, cell: (m) => <span className="num">{dateTime(m.receivedAt)}</span> },
    { key: 'subject', header: 'Subject', sortable: true, cell: (m) => <>{m.subject}<span className="cell2">{addr(m.from)}</span></> },
    { key: 'vendor', header: 'Vendor', cell: (m) => m.vendorId ? <Link className="ls-link" to={`/app/vendors?vendor=${encodeURIComponent(m.vendorId)}`}>{m.vendorId}</Link> : <span className="ui-dim">Unknown</span> },
    { key: 'signals', header: 'Signals', cell: (m) => <Signals list={m.signals} /> },
    { key: 'action', header: 'Action', cell: (m) => m.action === 'vendor_flagged' ? <Badge tone="danger">Vendor flagged</Badge> : <span className="ui-dim">none</span> },
  ];
  const clear = () => { setText(''); setFlagged(null); setVendorId(null); };

  return (
    <>
      <Head crumbs={[['Inbox']]} title="Inbox" sub="Supplier email forwarded from your AP mailbox. Each message is checked when it arrives. A bank-change request flags the vendor at once, between runs." />
      <div className="pn">
        <div className="ls-tools">
          <div className="ls-search"><Input type="search" aria-label="Search inbox" placeholder="Search sender, subject" value={text} onChange={(e) => setText(e.target.value)} /></div>
          <Select aria-label="Show" options={FILTER} value={onlyFlagged ? 'flagged' : 'all'} onChange={(v) => setFlagged(v === 'flagged' ? '1' : null)} />
          {vendorId && <Button size="sm" onClick={() => setVendorId(null)}>{`Vendor ${vendorId}: clear`}</Button>}
        </div>
        {list.error && !list.items.length ? (
          <div className="ls-err"><Banner tone="error" title="Could not load the inbox." onRetry={list.reload}>{list.error}</Banner></div>
        ) : (
          <>
            <DataTable caption="Inbox" columns={columns} rows={list.items} rowKey={(m) => m.id} loading={list.loading} activeKey={sel ?? undefined}
              sort={sort} onSortChange={(s) => setSortParam(s ? `${s.dir === 'desc' ? '-' : ''}${s.key}` : null)}
              onRowActivate={(m) => setSel(m.id, { push: true })}
              empty={filtered
                ? <EmptyState title="No messages match." action={<Button onClick={clear}>Clear filters</Button>}>Clear the search or show all messages.</EmptyState>
                : <EmptyState title="No email yet." action={<Link className="ui-btn ui-btn-secondary ui-btn-md" to="/app/new">See the forwarding address</Link>}>Forward your AP mailbox to the Paylock address. Messages show here with any risk signals.</EmptyState>} />
            <div className="ls-pager"><Pagination {...list.pagination} label="Inbox" /></div>
          </>
        )}
      </div>
      <MessageDrawer id={sel} listed={list.items.find((m) => m.id === sel)} onClose={() => setSel(null)} />
    </>
  );
}
