import { useState } from 'react';
import { api, downloadMock, MOCK } from '../lib/api';
import { money } from '../lib/format';
import { useRun } from '../lib/store';
import { Empty, Page, PayoutChip } from './ui';

export function Bank() {
  const { run } = useRun();
  const data = run.result;
  const runId = run.started?.runId;
  const [open, setOpen] = useState<string | null>(null);
  if (!data || !runId) return <Page title="Bank and outbox"><Empty>No run yet. Payments and emails appear here after you approve.</Empty></Page>;
  const nameOf = (id: string) => data.vendors?.find((v) => v.vendorId === id)?.name ?? id;
  const paid = data.payouts.filter((p) => p.status === 'processed' || p.status === 'pending').reduce((n, p) => n + (p.currency === 'INR' ? p.amount : 0), 0);

  const dl = (name: 'bank_upload.csv' | 'audit.json') => MOCK
    ? <button className="btn" onClick={() => downloadMock(name, data)}>Download {name}</button>
    : <a className="btn" href={api.fileUrl(runId, name)} download>Download {name}</a>;

  return (
    <Page title="Bank and outbox" lead="What was actually sent to the bank and to suppliers. Only approved payments appear here." actions={<>{dl('bank_upload.csv')}{dl('audit.json')}</>}>
      <div className="card">
        <h2>Bank payments {data.payouts.length > 0 && <span className="muted">{money(paid)} sent or pending</span>}</h2>
        {data.payouts.length === 0 ? <Empty>Nothing has been paid yet. Approve a batch first.</Empty> : (
          <table className="table">
            <thead><tr><th>Row</th><th>Vendor</th><th>Reference</th><th>Account</th><th className="r">Amount</th><th>Status</th></tr></thead>
            <tbody>
              {data.payouts.map((p) => (
                <tr key={p.rowId}>
                  <td className="num">{p.rowId}</td>
                  <td>{nameOf(p.vendorId)}</td>
                  <td className="mono">{p.reference}</td>
                  <td className="mono">{p.account ? `xxxx${p.account.slice(-4)}` : ''}{p.ifsc ? ` ${p.ifsc}` : ''}</td>
                  <td className="r num"><b>{money(p.amount, p.currency)}</b></td>
                  <td><PayoutChip s={p.status} />{p.note && <div className="muted">{p.note}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>Emails sent</h2>
        {data.outbox.length === 0 ? <Empty>No emails sent yet.</Empty> : (
          <ul className="mails">
            {data.outbox.map((m) => (
              <li key={m.id}>
                <button className="mail-head" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>
                  <b>{m.subject}</b><span className="muted">To {m.to}{m.vendorId ? `  (${nameOf(m.vendorId)})` : ''}</span>
                </button>
                {open === m.id && <pre className="mail-body">{m.body}</pre>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}
