import { useState, type ReactNode } from 'react';
import { api, MOCK } from '../../lib/api';
import { errText } from '../../lib/errors';
import { dateTime, money } from '../../lib/format';
import { CONN_STATUS, providerLabel } from '../../lib/labels';
import { changed, useLoad } from '../../lib/load';
import { mockConnect } from '../../lib/mock';
import { Link, navigate } from '../../lib/router';
import { useSessions } from '../../lib/sessions';
import type { CaseInspection, Connection, StartOptions } from '../../lib/types';
import { Empty, Head, St, TagBar, toast } from '../ui';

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

function useStart() {
  const { start } = useSessions();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async (o: StartOptions) => {
    setBusy(true); setErr(null);
    try {
      const id = await start(o);
      if (id) navigate(`/app/runs/${id}`);
    } catch (e) { setErr(errText(e)); }
    setBusy(false);
  };
  return { busy, err, go };
}

function Accounting({ conns }: { conns: Connection[] }) {
  const xero = useLoad(() => api.xeroStatus().catch(() => null), []);
  const { busy, err, go } = useStart();
  const [syncing, setSyncing] = useState(false);
  const [syncErr, setSyncErr] = useState<string | null>(null);
  const byProv = (p: string) => conns.find((c) => c.kind === 'accounting' && c.provider === p);
  const files = byProv('files');
  const xs = xero.data;
  const xeroConn: Connection = xs ? { kind: 'accounting', provider: 'xero', status: xs.connected ? 'connected' : 'not_connected', ...(xs.org ? { detail: xs.org } : {}) } : byProv('xero') ?? { kind: 'accounting', provider: 'xero', status: 'not_connected' };
  const qbo = byProv('qbo') ?? { kind: 'accounting', provider: 'qbo', status: 'not_connected' as const };

  const connect = (p: string) => {
    if (MOCK) { mockConnect(p); xero.reload(); changed(); toast(p === 'xero' ? 'Xero connected (demo company).' : `${providerLabel(p)} is not available in the demo.`); return; }
    window.location.href = api.connectUrl(p);
  };
  const sync = async () => {
    setSyncing(true); setSyncErr(null);
    try {
      const r = await api.xeroSync();
      xero.reload();
      toast(`${r.bills} bills ready to pay, ${r.vendors} vendors. Starting the run.`);
      await go({ caseDir: r.caseDir, trigger: 'connector', name: `Supplier run · ${today()}` });
    } catch (e) { setSyncErr(errText(e)); }
    setSyncing(false);
  };
  const disconnect = async () => {
    try { await api.xeroDisconnect(); xero.reload(); changed(); } catch (e) { setSyncErr(errText(e)); }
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
              <div className="btns"><button className="b pri" disabled={syncing || busy} onClick={() => void sync()}>{syncing ? 'Syncing…' : 'Sync bills now'}</button><button className="b" onClick={() => void disconnect()}>Disconnect</button></div>
            </>
          ) : <div className="btns"><button className="b pri" onClick={() => connect('xero')}>Connect Xero</button></div>)}
          {card(qbo, qbo.status === 'connected' ? null : <div className="btns"><button className="b" onClick={() => connect('qbo')}>Connect QuickBooks</button></div>)}
        </div>
        {(syncErr || err) && <p className="err" role="alert">{syncErr ?? err}</p>}
        <p className="hint">Paylock reads the bills marked ready to pay, the vendors and their bank details, and the invoice PDFs. After the payout it writes back paid, or held with the reason.{files?.status === 'connected' ? ` Until then, runs read files from ${files.detail ?? 'the upload folder'}.` : ''}</p>
      </div>
    </div>
  );
}

function Upload() {
  const cases = useLoad(() => api.listCases(), []);
  const models = useLoad(() => api.listModels(), []);
  const [path, setPath] = useState('');
  const [files, setFiles] = useState<CaseInspection | null>(null);
  const [reading, setReading] = useState(false);
  const [readErr, setReadErr] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const { busy, err, go } = useStart();

  const read = async (dir: string) => {
    if (!dir.trim()) return;
    setReading(true); setReadErr(null); setFiles(null);
    try { setFiles(await api.inspectCase(dir.trim())); } catch (e) { setReadErr(errText(e)); }
    setReading(false);
  };

  return (
    <div className="pn">
      <TagBar em="Tally, SAP and other exports">Upload files</TagBar>
      <div className="pb frm">
        <div className="full">
          <span className="fl">Folder</span>
          {cases.data && cases.data.length > 0 && (
            <div className="cases" style={{ marginBottom: 10 }}>
              {cases.data.slice(0, 6).map((c) => (
                <label key={c.path} className="case">
                  <input type="radio" name="case" value={c.path} checked={path === c.path} onChange={() => { setPath(c.path); void read(c.path); }} />
                  <b>{c.id}</b><span>{c.path}</span>
                </label>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="inp" style={{ flex: 1 }} aria-label="Folder path" value={path} placeholder="uploads/week-51" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void read(path); }} />
            <button className="b" disabled={!path.trim() || reading} onClick={() => void read(path)}>{reading ? 'Reading…' : 'Read folder'}</button>
          </div>
          <p className="hint">A folder under uploads/, samples/ or cases/ with the payment run, vendor master and ledger (CSV or XLSX), plus emails and invoice PDFs.</p>
          {(readErr || cases.error) && <p className="err" role="alert">{readErr ?? cases.error}</p>}
        </div>
        {files && (
          <>
            <div className="full">
              <dl className="kv2 inv">
                <dt>Payments</dt><dd className="num">{files.counts.payments}</dd>
                <dt>Vendors</dt><dd className="num">{files.counts.vendors}</dd>
                <dt>Ledger lines</dt><dd className="num">{files.counts.ledger}</dd>
                <dt>Emails</dt><dd className="num">{files.counts.inbox}</dd>
                <dt>Invoices, statements</dt><dd className="num">{files.counts.documents}</dd>
              </dl>
              {files.inputProblems.length > 0 && <div className="cfm r" style={{ marginTop: 10 }}><b>{files.inputProblems.length} problems reading the files.</b>{files.inputProblems.map((p, i) => <div key={i}>{p.message}</div>)}</div>}
              {files.mappingNotes.length > 0 && <p className="hint">{files.mappingNotes.join(' ')}</p>}
              {files.payments.length > 0 && (
                <details style={{ marginTop: 10 }}><summary className="lnk sm1">Show payments</summary>
                  <table className="rails"><tbody>{files.payments.map((p) => <tr key={p.rowId}><td className="num dim">{p.rowId}</td><td>{files.vendors.find((v) => v.vendorId === p.vendorId)?.name ?? p.vendorId}<span className="cell2">{p.invoiceRefs.join(', ')}, {p.mode}</span></td><td className="num" style={{ textAlign: 'right' }}>{money(p.amount, p.currency)}</td></tr>)}</tbody></table>
                </details>
              )}
            </div>
            <div><label className="fl" htmlFor="nm">Run name</label><input id="nm" className="inp" value={name} placeholder={`Supplier run · ${today()}`} onChange={(e) => setName(e.target.value)} /></div>
            <div>
              <label className="fl" htmlFor="mdl">Model</label>
              <select id="mdl" className="sel" value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">Workspace default{models.data ? ` (${models.data.default})` : ''}</option>
                {models.data?.models.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
              </select>
              <p className="hint">Code checks run the same with any model.</p>
            </div>
            <div className="full">
              <button className="b pri" style={{ height: 40 }} disabled={busy || files.counts.payments === 0} onClick={() => void go({ caseDir: files.dir, name: name.trim() || `Supplier run · ${today()}`, trigger: 'upload', ...(model ? { model } : {}) })}>{busy ? 'Starting…' : 'Start run'}</button>
              {files.counts.payments === 0 && <p className="hint">This folder has no payment run file.</p>}
              {err && <p className="err" role="alert">{err}</p>}
            </div>
          </>
        )}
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
        sub="Connect once. After that a run starts by itself when bills are marked ready to pay, or on payment day. Nothing pays until a named person signs." />
      {ws.error && <p className="err" role="alert">{ws.error}</p>}
      <div className="ngrid">
        <div>
          <Accounting conns={conns} />
          <div className="pn">
            <TagBar right={<ConnChip c={mailbox} />}>AP mailbox</TagBar>
            <div className="pb">
              <span className="fl">Forward supplier email to</span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <code className="addr">{addr ?? '…'}</code>
                {addr && <button className="b sm" onClick={() => { void navigator.clipboard?.writeText(addr).then(() => toast('Address copied.'), () => undefined); }}>Copy</button>}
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
            <p className="hint pb" style={{ marginTop: 0 }}>One rail per currency, set in <Link to="/app/settings">settings</Link>. Payout status goes back to the books.</p>
          </div>
          <Upload />
        </div>
        <div className="pn drw">
          <TagBar>How runs start</TagBar>
          <div className="pb">
            <ul className="req" style={{ marginTop: 0 }}>
              <li className={acct ? 'ok' : ''}>Accounting system connected</li>
              <li className={mailbox?.status === 'connected' ? 'ok' : ''}>AP mailbox forwarded</li>
              <li className={rails.some((r) => r.status === 'connected') ? 'ok' : ''}>A payout rail for each currency</li>
              <li className={notify.some((n) => n.status === 'connected') ? 'ok' : ''}>Approver notified by email</li>
            </ul>
            <dl className="kv2" style={{ marginTop: 14 }}>
              <dt>Payment day</dt><dd>{sched ? cronText(sched.cron) : 'Not scheduled'}</dd>
              <dt>Model</dt><dd>{settings.data?.defaultModel ?? '…'}</dd>
              <dt>Watchdog</dt><dd>{settings.data ? `${Math.round(settings.data.watchdogSeconds / 60)} min` : '…'}</dd>
              <dt>Notify</dt><dd>{notify.filter((n) => n.status === 'connected').map((n) => providerLabel(n.provider)).join(', ') || 'In app only'}</dd>
            </dl>
            <p className="hint" style={{ marginTop: 14 }}>When a run is ready, the approver gets an email and a notice here. Held payments come with the reason and the source.</p>
            <Link className="b wide" style={{ marginTop: 12 }} to="/app/settings">Change settings</Link>
          </div>
        </div>
      </div>
    </>
  );
}
