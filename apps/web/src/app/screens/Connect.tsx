import { useState, type ReactNode } from 'react';
import { Banner, Button, Dialog, Skeleton, confirm, toast } from '../../components';
import { NewRunHost, openNewRun } from '../NewRunDialog';
import { api } from '../../lib/api';
import { errText } from '../../lib/errors';
import { dateTime } from '../../lib/format';
import { CONN_STATUS, providerLabel } from '../../lib/labels';
import { changed, useLoad } from '../../lib/load';
import { Link, navigate } from '../../lib/router';
import { useSessions } from '../../lib/sessions';
import type { Connection } from '../../lib/types';
import { Empty, Head, St, TagBar } from '../ui';

const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
/** "30 7 * * 5" -> "Fridays at 07:30". Anything else is shown as written. */
export function cronText(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\d)$/.exec(cron.trim());
  if (m) return `${DAYS[Number(m[3]) % 7]} at ${m[2]!.padStart(2, '0')}:${m[1]!.padStart(2, '0')}`;
  const d = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron.trim());
  if (d) return `Every day at ${d[2]!.padStart(2, '0')}:${d[1]!.padStart(2, '0')}`;
  return cron;
}

const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const ConnChip = ({ c }: { c?: Connection }) => { const [k, t] = CONN_STATUS[c?.status ?? 'not_connected']; return <St k={k}>{t}</St>; };

function Accounting({ conns }: { conns: Connection[] }) {
  const xero = useLoad(() => api.xeroStatus().catch(() => null), []);
  const { start } = useSessions();
  const [syncing, setSyncing] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const byProv = (p: string) => conns.find((c) => c.kind === 'accounting' && c.provider === p);
  const files = byProv('files');
  const xs = xero.data;
  const xeroConn: Connection = xs ? { kind: 'accounting', provider: 'xero', status: xs.connected ? 'connected' : 'not_connected', ...(xs.org ? { detail: xs.org } : {}) } : byProv('xero') ?? { kind: 'accounting', provider: 'xero', status: 'not_connected' };
  const qbo = byProv('qbo') ?? { kind: 'accounting', provider: 'qbo', status: 'not_connected' as const };

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await toast.promise(api.xeroSync(), {
        loading: 'Syncing bills from Xero',
        success: (v) => `${v.bills} bills ready to pay, ${v.vendors} vendors. Starting the run.`,
        error: (e) => `Could not sync. ${errText(e)}`,
      });
      xero.reload();
      const id = await start({ caseDir: r.caseDir, trigger: 'connector', name: `Supplier run · ${today()}` });
      if (id) navigate(`/app/runs/${id}`);
    } catch (e) {
      toast.error(`Could not start the run. ${errText(e)}`);
    }
    setSyncing(false);
  };
  const disconnect = () => {
    void confirm({
      title: 'Disconnect Xero?', tone: 'danger', confirmLabel: 'Disconnect',
      body: 'Paylock stops reading bills and writing back paid status. Runs already started are not affected. You can connect again at any time.',
      action: async () => { await api.xeroDisconnect(); xero.reload(); changed(); toast.success('Xero disconnected.'); },
    });
  };

  const card = (c: Connection, body: ReactNode) => (
    <div className="conn">
      <div className="conn-h"><b>{providerLabel(c.provider)}</b><ConnChip c={c} /></div>
      {c.detail && <span className="conn-d">{c.detail}</span>}
      {body}
    </div>
  );

  return (
    <div className="pn">
      <TagBar em="Bills, vendors, bank details">Accounting system</TagBar>
      <div className="pb">
        <div className="conns">
          {card(xeroConn, xeroConn.status === 'connected' ? (
            <>
              {xs?.lastSync && <span className="conn-d">Last sync {dateTime(xs.lastSync)}</span>}
              <div className="btns"><Button variant="primary" loading={syncing} onClick={() => void sync()}>Sync bills now</Button><Button onClick={disconnect} disabled={syncing}>Disconnect</Button></div>
            </>
          ) : <div className="btns"><Button variant="primary" onClick={() => setConnectOpen(true)}>Connect Xero</Button></div>)}
          {card(qbo, qbo.status === 'connected' ? null : <div className="btns"><Button disabled>QuickBooks, not available yet</Button></div>)}
        </div>
        <p className="hint">Paylock reads the bills marked ready to pay, the vendors and their bank details, and the invoice PDFs. After the payout it writes back paid, or held with the reason.{files?.status === 'connected' ? ` Until then, runs read files from ${files.detail ?? 'the upload folder'}.` : ''}</p>
      </div>
      <Dialog open={connectOpen} onClose={() => setConnectOpen(false)} title="Connect Xero" size="sm"
        onSubmit={() => { toast.info('Opening Xero.'); window.location.href = api.connectUrl('xero'); }}
        footer={<><Button onClick={() => setConnectOpen(false)}>Cancel</Button><Button type="submit" variant="primary">Continue to Xero</Button></>}>
        <p>You sign in to Xero and choose the organisation. Paylock then reads the bills marked ready to pay, the vendors and their bank details, and the invoice PDFs. After a payout it writes back paid, or held with the reason. It never pays without a named person signing.</p>
      </Dialog>
    </div>
  );
}

function NewRunPanel() {
  return (
    <div className="pn">
      <TagBar em="Tally, SAP and other exports">Upload files</TagBar>
      <div className="pb">
        <p className="hint">Start a run from a folder with the payment run, vendor master and ledger (CSV or XLSX), plus emails and invoice PDFs.</p>
        <Button variant="primary" onClick={openNewRun}>New run</Button>
      </div>
    </div>
  );
}

export function Connect() {
  const ws = useLoad(() => api.getWorkspace(), []);
  const settings = useLoad(() => api.getSettings(), []);
  const conns = ws.data?.connections ?? [];
  const mailbox = conns.find((c) => c.kind === 'mailbox');
  const rails = conns.filter((c) => c.kind === 'rail');
  const notify = conns.filter((c) => c.kind === 'notify');
  const addr = mailbox?.detail?.split(/[,:]/)[0]?.trim();
  const acct = conns.some((c) => c.kind === 'accounting' && c.status === 'connected');
  const sched = settings.data?.schedule;

  return (
    <>
      <Head crumbs={[['Runs', '/app/runs'], ['Connect']]} title="Connect and run"
        acts={<Button variant="primary" onClick={openNewRun}>New run</Button>}
        sub="Connect once. After that a run starts by itself when bills are marked ready to pay, or on payment day. Nothing pays until a named person signs." />
      <NewRunHost />
      {ws.error && <Banner tone="error" title="Could not load the workspace." onRetry={ws.reload}>{ws.error}</Banner>}
      {ws.loading && !ws.data && <Skeleton lines={5} />}
      <div className="ngrid">
        <div>
          <Accounting conns={conns} />
          <div className="pn">
            <TagBar right={<ConnChip c={mailbox} />}>AP mailbox</TagBar>
            <div className="pb">
              <span className="fl">Forward supplier email to</span>
              <div className="btns">
                <code className="addr">{addr ?? '…'}</code>
                {addr && <Button size="sm" onClick={() => { navigator.clipboard?.writeText(addr).then(() => toast.success('Address copied.'), () => toast.error('Could not copy. Select the address and copy it.')); }}>Copy</Button>}
              </div>
              {mailbox?.detail && mailbox.detail !== addr && <p className="hint">{mailbox.detail.replace(`${addr}`, '').replace(/^[,:]\s*/, '')}</p>}
              <p className="hint">Set your AP mailbox to forward a copy here. Between runs, a bank-change email flags the vendor at once, and the next run holds any payment to it. See the <Link to="/app/inbox">inbox</Link>.</p>
            </div>
          </div>
          <div className="pn">
            <TagBar em="Sandbox">Payout rails</TagBar>
            {rails.length === 0 ? <Empty title="No rail set up.">Choose a rail for each currency in <Link to="/app/settings">settings</Link>.</Empty> : (
              <table className="t"><thead><tr><th>Rail</th><th>Currencies</th><th>Status</th></tr></thead>
                <tbody>{rails.map((r) => <tr key={r.provider}><td className="strong">{providerLabel(r.provider)}</td><td className="num">{r.detail ?? ''}</td><td><ConnChip c={r} /></td></tr>)}</tbody></table>
            )}
            <p className="hint pb">One rail per currency, set in <Link to="/app/settings">settings</Link>. Payout status goes back to the books.</p>
          </div>
          <NewRunPanel />
        </div>
        <div className="pn drw">
          <TagBar>How runs start</TagBar>
          <div className="pb">
            <ul className="req">
              <li className={acct ? 'ok' : ''}>Accounting system connected</li>
              <li className={mailbox?.status === 'connected' ? 'ok' : ''}>AP mailbox forwarded</li>
              <li className={rails.some((r) => r.status === 'connected') ? 'ok' : ''}>A payout rail for each currency</li>
              <li className={notify.some((n) => n.status === 'connected') ? 'ok' : ''}>Approver notified by email</li>
            </ul>
            <dl className="kv2">
              <dt>Payment day</dt><dd>{sched ? cronText(sched.cron) : 'Not scheduled'}</dd>
              <dt>Model</dt><dd>{settings.data?.defaultModel ?? '…'}</dd>
              <dt>Watchdog</dt><dd>{settings.data ? `${Math.round(settings.data.watchdogSeconds / 60)} min` : '…'}</dd>
              <dt>Notify</dt><dd>{notify.filter((n) => n.status === 'connected').map((n) => providerLabel(n.provider)).join(', ') || 'In app only'}</dd>
            </dl>
            <p className="hint">When a run is ready, the approver gets an email and a notice here. Held payments come with the reason and the source.</p>
            <Link className="b wide" to="/app/settings">Change settings</Link>
          </div>
        </div>
      </div>
    </>
  );
}
