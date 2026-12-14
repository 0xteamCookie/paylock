import { api } from '../../lib/api';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import type { ApprovalCall } from '../../lib/run';
import { useSessions } from '../../lib/sessions';
import { asReleaseCard, ToolApproval } from '../approval';
import { Empty, Head, LoadError, St, TagBar } from '../ui';

interface Item { runId: string; call: ApprovalCall }

function ReleaseLink({ runId, runName, call }: { runId: string; runName: string; call: ApprovalCall }) {
  const card = asReleaseCard(call.args);
  const done = call.state === 'allowed' || call.state === 'denied';
  return (
    <div className="pn">
      <TagBar em={runName}>release_payments</TagBar>
      <div className="pb">
        <h3 style={{ fontWeight: 500, fontSize: 17, letterSpacing: '-.01em' }}>Release {card?.payments.length ?? ''} payments</h3>
        {card && <p className="num" style={{ marginTop: 6, whiteSpace: 'normal' }}>{card.total}</p>}
        {card && <div className="hashb">sha256 {card.decisionsHash.slice(0, 12)}…{card.decisionsHash.slice(-4)}<br />{card.excluded.count} held rows left out{card.dualApproval ? ', two approvers needed' : ''}</div>}
        {done ? <p style={{ marginTop: 12 }}><St k={call.state === 'allowed' ? 'ok' : 'no'}>{call.state === 'allowed' ? 'Approved' : 'Rejected'}</St></p> : (
          <>
            <div className="btns" style={{ display: 'flex', gap: 8, marginTop: 12 }}><Link className="b pri" to={`/app/runs/${runId}`}>Review on the approval card</Link></div>
            <p className="hint">Releases are signed on the run's approval card, next to the decisions the signature binds.</p>
          </>
        )}
      </div>
    </div>
  );
}

export function Approvals() {
  const { sessions } = useSessions();
  const runs = useLoad(() => api.listRuns(), []);
  const vendors = useLoad(() => api.listVendors().catch(() => []), []);
  const nameOfRun = (id: string) => runs.data?.find((r) => r.id === id)?.name ?? id;
  const nameOf = (id: string) => vendors.data?.find((v) => v.id === id)?.name ?? id;
  const items: Item[] = Object.entries(sessions).flatMap(([runId, s]) => s.approvals.map((call) => ({ runId, call })));
  const pending = items.filter((i) => i.call.state === 'pending' || i.call.state === 'sending')
    .sort((a, b) => Number(b.call.name === 'release_payments') - Number(a.call.name === 'release_payments'));
  const done = items.filter((i) => i.call.state === 'allowed' || i.call.state === 'denied');
  const card = (i: Item) => i.call.name === 'release_payments'
    ? <ReleaseLink key={i.runId + i.call.id} runId={i.runId} runName={nameOfRun(i.runId)} call={i.call} />
    : <ToolApproval key={i.runId + i.call.id} runId={i.runId} runName={nameOfRun(i.runId)} call={i.call} nameOf={nameOf} showRun />;

  return (
    <>
      <Head crumbs={[['Approvals']]} title="Approvals" sub="The agent stops here before it releases money, emails a supplier or changes bank details. Each request shows its exact arguments." />
      {runs.error && !runs.data && <LoadError error={runs.error} retry={runs.reload} />}
      {pending.length ? pending.map(card) : (
        <div className="pn"><Empty title="Nothing waiting.">When the agent asks to release payments, email a supplier or change a bank account, the request appears here with its arguments, and you are notified.</Empty></div>
      )}
      {done.length > 0 && <><h2 className="h2s">Answered</h2>{done.map(card)}</>}
    </>
  );
}
