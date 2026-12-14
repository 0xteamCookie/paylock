import { useEffect, useRef, useState } from 'react';
import { Badge, Banner, Button, EmptyState, Pagination, Select, Skeleton, Tabs, cursorQuery, toast, useUrlState, usePaginatedQuery } from '../../components';
import { api, pagedRaw } from '../../lib/api';
import { dateTime, moneyList } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import { useSessions } from '../../lib/sessions';
import type { ApprovalItem } from '../../lib/types';
import { asReleaseCard, ExpiredNote, SignReleaseDialog, SignToolDialog, toolLabel, TOOL_LABEL, useMe, useReject } from '../approval';
import { Head, TagBar } from '../ui';
import { focusAfterRemoval } from '../focusAfterRemoval';

const TOOLS = [{ value: 'all', label: 'All tools' }, ...Object.entries(TOOL_LABEL).map(([value, label]) => ({ value, label }))];
const POLL_MS = 30_000;

function useVendorName(id: string | undefined) {
  const [name, setName] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    pagedRaw.vendorsByIds([id]).then((v) => { if (live && v[0]) setName({ id, name: v[0].name }); }, () => {});
    return () => { live = false; };
  }, [id]);
  return (v: string) => (name && name.id === v ? name.name : v);
}

function Row({ item, onSign, onAct }: { item: ApprovalItem; onSign(i: ApprovalItem): void; onAct(i: ApprovalItem): void }) {
  const reject = useReject();
  const pending = item.status === 'pending';
  const release = item.tool === 'release_payments';
  const rejectIt = () => { onAct(item); void reject({
    runId: item.runId, toolCallId: item.toolCallId,
    title: release ? 'Reject this release?' : 'Reject this call?',
    effect: release ? 'Nothing will be paid and the agent’s release request is closed.' : 'The agent is told it was rejected and continues without it.',
    done: release ? 'Rejected. Nothing was paid.' : 'Rejected.',
  }); };
  return (
    <div className="pn" data-focus-row>
      <TagBar em={item.runName}>{toolLabel(item.tool)}</TagBar>
      <div className="pb">
        <h3 className="ap-title">{item.summary}</h3>
        {release && item.totals.length > 0 && <p className="num ap-sub">{moneyList(item.totals)}</p>}
        {release && item.hash && <div className="hashb">sha256 {item.hash.slice(0, 12)}…{item.hash.slice(-4)}<br />{item.held.length ? `Held, not released: ${moneyList(item.held)}` : 'No held rows'}{item.dualApproval ? ', two approvers needed' : ''}</div>}
        <p className="hint">Requested {dateTime(item.requestedAt)}</p>
        {pending ? (
          <>
            {item.needsSecond && item.firstSigner && <p className="ap-ctx"><Badge tone="cobalt">Waiting for a second approver</Badge> {item.firstSigner.name} signed first.</p>}
            <div className="ap-acts">
              <Button variant="primary" onClick={() => { onAct(item); onSign(item); }}>{item.needsSecond ? 'Review and sign' : release ? 'Review and sign' : 'Review and approve'}</Button>
              <Button variant="danger" onClick={rejectIt}>Reject</Button>
              <Link className="ui-btn ui-btn-secondary ui-btn-md" to={`/app/runs/${item.runId}`}>Open run</Link>
            </div>
          </>
        ) : item.outcome === 'expired' ? <ExpiredNote runId={item.runId} /> : (
          <p className="ap-ctx">
            <Badge tone={item.outcome === 'approved' ? 'success' : 'danger'}>{item.outcome === 'approved' ? 'Approved' : 'Rejected'}</Badge>
            {item.decidedBy && ` by ${item.decidedBy}`}{item.decidedAt && ` on ${dateTime(item.decidedAt)}`}{' '}
            <Link to={`/app/runs/${item.runId}`}>Open run</Link>
          </p>
        )}
      </div>
    </div>
  );
}

function List({ status, tool, onSign }: { status: 'pending' | 'done'; tool: string; onSign(i: ApprovalItem): void }) {
  const q = usePaginatedQuery<ApprovalItem>(
    (p, signal) => api.listApprovals(cursorQuery(p, { status, tool: tool === 'all' ? undefined : tool }), signal),
    { pageSize: 25, deps: [status, tool], urlParam: 'page' },
  );
  const reload = q.reload;
  const latest = useRef(q.items);
  latest.current = q.items;
  const onAct = (item: ApprovalItem) => {
    const key = `${item.runId}:${item.toolCallId}`;
    focusAfterRemoval({ rows: '[data-focus-row]', index: latest.current.indexOf(item), gone: () => !latest.current.some((i) => `${i.runId}:${i.toolCallId}` === key) });
  };
  useEffect(() => {
    window.addEventListener('paylock:changed', reload);
    const t = setInterval(reload, POLL_MS);
    return () => { window.removeEventListener('paylock:changed', reload); clearInterval(t); };
  }, [reload]);

  if (q.error && !q.items.length) return <Banner tone="error" title="Could not load approvals." onRetry={q.reload}>{q.error}</Banner>;
  if (q.loading && !q.items.length) return <Skeleton lines={6} label="Loading approvals" />;
  if (!q.items.length) {
    return status === 'pending'
      ? <div className="pn" data-focus-empty tabIndex={-1}><EmptyState title="Nothing waiting">When the agent asks to release payments, email a supplier or change a bank account, the request appears here with its arguments, and you are notified.</EmptyState></div>
      : <div className="pn" data-focus-empty tabIndex={-1}><EmptyState title="No answered requests">Approved, rejected and expired requests appear here.</EmptyState></div>;
  }
  return (
    <>
      {q.error && <Banner tone="error" title="Could not refresh." onRetry={q.reload}>{q.error}</Banner>}
      {q.items.map((i) => <Row key={`${i.runId}:${i.toolCallId}`} item={i} onSign={onSign} onAct={onAct} />)}
      <Pagination {...q.pagination} label="Approvals pages" />
    </>
  );
}

export function Approvals() {
  const me = useMe();
  const { sessions, watch } = useSessions();
  const [tool, setTool] = useUrlState('tool');
  const [active, setActive] = useState<ApprovalItem | null>(null);
  const count = useLoad(() => api.listApprovals(cursorQuery({ limit: 1 }, { status: 'pending' })).then((p) => p.total ?? p.items.length), []);
  const toolValue = tool && TOOL_LABEL[tool] ? tool : 'all';

  const onSign = (i: ApprovalItem) => {
    watch(i.runId);
    setActive(i);
  };
  const live = active ? sessions[active.runId]?.approvals.find((c) => c.id === active.toolCallId) : undefined;
  const nameOf = useVendorName(active && active.tool !== 'release_payments' && typeof live?.args?.['vendorId'] === 'string' ? live.args['vendorId'] as string : undefined);
  const card = live ? asReleaseCard(live.args) : null;
  const firstSigner = live?.firstSigner ?? active?.firstSigner;
  const close = () => { setActive(null); };

  useEffect(() => { if (me.error) toast.error('Could not read who you are.', { id: 'me-error' }); }, [me.error]);

  const filter = (
    <div className="ap-filters">
      <Select aria-label="Filter by tool" size="sm" value={toolValue} options={TOOLS} onChange={(v) => setTool(v === 'all' ? null : v)} />
    </div>
  );
  const panel = (status: 'pending' | 'done') => <>{filter}<List status={status} tool={toolValue} onSign={onSign} /></>;

  return (
    <>
      <Head crumbs={[['Approvals']]} title="Approvals" sub="The agent stops here before it releases money, emails a supplier or changes bank details. Each request shows its exact arguments." />
      <Tabs label="Approval status" urlParam="status" defaultValue="pending" tabs={[
        { id: 'pending', label: 'Pending', ...(count.data !== undefined ? { count: count.data } : {}), panel: panel('pending') },
        { id: 'done', label: 'Done', panel: panel('done') },
      ]} />
      {active && active.tool === 'release_payments' && (
        <SignReleaseDialog open onClose={close} runId={active.runId} toolCallId={active.toolCallId} me={me.data}
          summary={{ totals: active.totals, held: active.held, hash: card?.decisionsHash ?? active.hash ?? '', dual: card?.dualApproval ?? active.dualApproval, firstSigner, card }} />
      )}
      {active && active.tool !== 'release_payments' && (
        <SignToolDialog open onClose={close} runId={active.runId} toolCallId={active.toolCallId} me={me.data}
          summary={{ tool: active.tool, summary: active.summary, args: live?.args, nameOf }} />
      )}
    </>
  );
}
