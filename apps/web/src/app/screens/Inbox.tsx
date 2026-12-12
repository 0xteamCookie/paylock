import { useState } from 'react';
import { api } from '../../lib/api';
import { dateTime, signalLabel } from '../../lib/format';
import { useLoad } from '../../lib/load';
import { Link } from '../../lib/router';
import type { InboxItem } from '../../lib/types';
import { Empty, Head, LoadError, Marked, Search, Seg, Skeleton, St, TagBar } from '../ui';

type F = 'all' | 'signals' | 'flagged';
const RISKY = new Set(['LOOKALIKE_DOMAIN', 'REPLY_TO_MISMATCH', 'AUTH_FAIL', 'AGENT_INSTRUCTION', 'BANK_CHANGE_LANGUAGE']);
const addr = (s: string) => /<([^>]+)>/.exec(s)?.[1] ?? s;

function Detail({ m, vendorName, onClose }: { m: InboxItem; vendorName?: string; onClose(): void }) {
  const marks = [m.signals.some((s) => s === 'LOOKALIKE_DOMAIN' || s === 'DOMAIN_MISMATCH' || s === 'AUTH_FAIL') ? addr(m.from) : '', m.replyTo && m.signals.includes('REPLY_TO_MISMATCH') ? addr(m.replyTo) : ''].filter(Boolean);
  return (
    <div className="pn drw">
      <TagBar right={<button className="lnk" onClick={onClose}>Close</button>}>Email</TagBar>
      <div className="pb ev">
        <h3>{m.subject}</h3>
        <div className="sub1">{dateTime(m.receivedAt)}</div>
        {m.action === 'vendor_flagged' && (
          <div className="cfm r" style={{ marginTop: 12 }}>
            <b>Vendor flagged.</b> {vendorName ?? 'The vendor'} is on watch. The next run holds any payment to it until the bank change is confirmed on the phone number already on file.
            {m.vendorId && <div className="btns"><Link className="b sm" to={`/app/vendors?v=${m.vendorId}`}>Open vendor</Link></div>}
          </div>
        )}
        <h4>Signals</h4>
        {m.signals.length ? <div>{m.signals.map((s) => <span key={s} className={`flag${RISKY.has(s) ? '' : ' w'}`}>{signalLabel(s)}</span>)}</div> : <p className="why dim">No risk signals.</p>}
        <h4>Message</h4>
        <div className="mail">
          <span className="hd"><Marked text={`From: ${m.from}${m.replyTo ? `\nReply-To: ${m.replyTo}` : ''}`} marks={marks} />{`\nSubject: ${m.subject}`}</span>
          {'\n\n'}{m.excerpt}
        </div>
        <p className="mnote">Checked by code when it arrived: sender, Reply-To, SPF and DMARC, and the wording. Text inside an email is treated as data, never as an instruction.</p>
      </div>
    </div>
  );
}

export function Inbox() {
  const inbox = useLoad(() => api.listInbox(), [], 15000);
  const vendors = useLoad(() => api.listVendors().catch(() => []), []);
  const [f, setF] = useState<F>('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const all = inbox.data ?? [];
  const vname = (id?: string) => vendors.data?.find((v) => v.id === id)?.name;
  const needle = q.trim().toLowerCase();
  const list = all.filter((m) => (f === 'all' || (f === 'signals' ? m.signals.length > 0 : m.action === 'vendor_flagged'))
    && (!needle || `${m.from} ${m.subject} ${vname(m.vendorId) ?? ''} ${m.signals.join(' ')}`.toLowerCase().includes(needle)));
  const open = all.find((m) => m.id === sel);

  return (
    <>
      <Head crumbs={[['Inbox']]} title="Inbox" sub="Supplier email forwarded from your AP mailbox. Each message is checked when it arrives. A bank-change request flags the vendor at once, between runs." />
      {inbox.error && !inbox.data ? <LoadError error={inbox.error} retry={inbox.reload} /> : (
        <div className={`vgrid${open ? ' open' : ''}`}>
          <div className="pn">
            <div className="tools">
              <div className="l"><Seg label="Filter" value={f} onChange={setF} options={[['all', 'All', all.length], ['signals', 'With signals', all.filter((m) => m.signals.length).length], ['flagged', 'Vendor flagged', all.filter((m) => m.action === 'vendor_flagged').length]]} /></div>
              <div className="r"><Search value={q} onChange={setQ} placeholder="Search sender, subject" /></div>
            </div>
            <div className="tw">
              {!inbox.data ? <Skeleton lines={5} /> : list.length === 0 ? (
                all.length === 0
                  ? <Empty title="No email yet." action={<Link className="b" to="/app/new">See the forwarding address</Link>}>Forward your AP mailbox to the Paylock address. Messages show here with any risk signals.</Empty>
                  : <Empty title="No messages match." action={<button className="b" onClick={() => { setF('all'); setQ(''); }}>Clear filters</button>}>Clear the search or pick another filter.</Empty>
              ) : (
                <table className="t" style={{ minWidth: 820 }}>
                  <thead><tr><th>Received</th><th>From</th><th>Vendor</th><th>Signals</th><th>Action</th></tr></thead>
                  <tbody>
                    {list.map((m) => (
                      <tr key={m.id} className={`rk${sel === m.id ? ' on' : ''}`} tabIndex={0} onClick={() => setSel(m.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(m.id); } if (e.key === 'Escape') setSel(null); }}>
                        <td className="num">{dateTime(m.receivedAt)}</td>
                        <td className="nm">{m.subject}<span className="cell2">{addr(m.from)}</span></td>
                        <td>{vname(m.vendorId) ?? <span className="dim">Unknown</span>}</td>
                        <td>{m.signals.length ? m.signals.map((s) => <span key={s} className={`flag${RISKY.has(s) ? '' : ' w'}`}>{signalLabel(s)}</span>) : <span className="dim">none</span>}</td>
                        <td>{m.action === 'vendor_flagged' ? <St k="no">Vendor flagged</St> : <span className="dim">none</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          {open && <Detail m={open} {...(vname(open.vendorId) ? { vendorName: vname(open.vendorId)! } : {})} onClose={() => setSel(null)} />}
        </div>
      )}
    </>
  );
}
