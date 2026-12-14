import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { dateOnly, dateTime } from '../../lib/format';
import { useLoad } from '../../lib/load';
import type { Vendor, VendorFlag } from '../../lib/types';
import { Empty, Head, LoadError, Search, Seg, Skeleton, TagBar } from '../ui';

const FLAG: Record<VendorFlag['code'], [string, string]> = {
  BANK_CHANGE_REQUESTED: ['Bank change requested', ''],
  LOOKALIKE_SENDER: ['Lookalike sender', ''],
  SHARED_ACCOUNT: ['Shared account', ''],
  NEW_VENDOR: ['New vendor', 'w'],
  BANK_UNVERIFIED: ['Unverified bank', 'w'],
};
const Flag = ({ f }: { f: VendorFlag }) => <span className={`flag ${FLAG[f.code]?.[1] ?? ''}`} title={f.detail}>{FLAG[f.code]?.[0] ?? f.code}</span>;

type F = 'all' | 'flag' | VendorFlag['code'];

function Drawer({ v, onClose }: { v: Vendor; onClose(): void }) {
  return (
    <div className="pn drw">
      <TagBar right={<button className="lnk" onClick={onClose}>Close</button>}>{v.id}</TagBar>
      <div className="pb ev">
        <h3>{v.name}</h3>
        <div className="sub1">{[v.country, v.currency].filter(Boolean).join(', ')}</div>
        <h4>Flags</h4>
        {v.flags.length ? v.flags.map((f) => (
          <p key={f.code} className="why" style={{ marginBottom: 8 }}><Flag f={f} /> {f.detail}<span className="cell2">Since {dateOnly(f.since)}, from {f.source}</span></p>
        )) : <p className="why dim">No flags.</p>}
        <h4>Bank</h4>
        <dl className="kv2"><dt>Account</dt><dd className="num">{v.bankMasked ?? 'not on file'}</dd><dt>Verified</dt><dd>{v.bankVerifiedOn ? dateOnly(v.bankVerifiedOn) : 'not verified'}</dd></dl>
        <h4>Contact</h4>
        <dl className="kv2"><dt>Email</dt><dd style={{ overflowWrap: 'anywhere' }}>{v.email ?? 'none'}</dd><dt>Created</dt><dd>{v.createdOn ? dateOnly(v.createdOn) : 'unknown'}</dd><dt>Last paid</dt><dd>{v.lastPaid ? dateTime(v.lastPaid) : 'never'}</dd></dl>
        <p className="hint" style={{ marginTop: 14 }}>Bank details come from the vendor master. A change is only accepted after a call-back to a number already on file.</p>
      </div>
    </div>
  );
}

export function Vendors() {
  const vendors = useLoad(() => api.listVendors(), []);
  const [f, setF] = useState<F>('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(() => new URLSearchParams(location.search).get('v'));
  const all = vendors.data ?? [];
  useEffect(() => {
    const h = () => setSel(new URLSearchParams(location.search).get('v'));
    window.addEventListener('paylock:navigate', h);
    return () => window.removeEventListener('paylock:navigate', h);
  }, []);
  const needle = q.trim().toLowerCase();
  const list = all.filter((v) => (f === 'all' || (f === 'flag' ? v.flags.length > 0 : v.flags.some((x) => x.code === f)))
    && (!needle || `${v.id} ${v.name} ${v.country ?? ''} ${v.currency ?? ''}`.toLowerCase().includes(needle)));
  const open = all.find((v) => v.id === sel);
  const n = (c: VendorFlag['code']) => all.filter((v) => v.flags.some((x) => x.code === c)).length;

  return (
    <>
      <Head crumbs={[['Vendors']]} title="Vendors" sub="The vendor master from your accounting system, with watch flags. Flags update when a run or a forwarded email changes what we know." />
      {vendors.error && !vendors.data ? <LoadError error={vendors.error} retry={vendors.reload} /> : (
        <div className={`vgrid${open ? ' open' : ''}`}>
          <div className="pn">
            <div className="tools">
              <div className="l"><Seg label="Flag" value={f} onChange={setF} options={[['all', 'All'], ['flag', 'Flagged', all.filter((v) => v.flags.length).length], ['BANK_CHANGE_REQUESTED', 'Bank change', n('BANK_CHANGE_REQUESTED')], ['NEW_VENDOR', 'New', n('NEW_VENDOR')], ['BANK_UNVERIFIED', 'Unverified bank', n('BANK_UNVERIFIED')], ['SHARED_ACCOUNT', 'Shared account', n('SHARED_ACCOUNT')]]} /></div>
              <div className="r"><Search value={q} onChange={setQ} placeholder="Search vendors" /></div>
            </div>
            <div className="tw">
              {!vendors.data ? <Skeleton lines={6} /> : list.length === 0 ? (
                <Empty title={all.length ? 'No vendors match.' : 'No vendors yet.'} {...(all.length ? { action: <button className="b" onClick={() => { setF('all'); setQ(''); }}>Clear filters</button> } : {})}>{all.length ? 'Clear the search or pick another flag.' : 'Vendors appear once the accounting system is connected or a run has read a vendor master.'}</Empty>
              ) : (
                <table className="t" style={{ minWidth: 820 }}>
                  <thead><tr><th>ID</th><th>Vendor</th><th>Country</th><th>Currency</th><th>Bank</th><th>Verified</th><th>Flags</th></tr></thead>
                  <tbody>
                    {list.map((v) => (
                      <tr key={v.id} className={`rk${sel === v.id ? ' on' : ''}`} tabIndex={0} onClick={() => setSel(v.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(v.id); } if (e.key === 'Escape') setSel(null); }}>
                        <td className="num dim">{v.id}</td>
                        <td className="nm">{v.name}<span className="cell2">{v.email?.replace(/^.*@/, '')}</span></td>
                        <td>{v.country ?? ''}</td><td>{v.currency ?? ''}</td>
                        <td className="num">{v.bankMasked ?? ''}</td>
                        <td className="num">{v.bankVerifiedOn ? dateOnly(v.bankVerifiedOn) : <span className="dim">none</span>}</td>
                        <td>{v.flags.length ? v.flags.map((x) => <Flag key={x.code} f={x} />) : <span className="dim">none</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          {open && <Drawer v={open} onClose={() => setSel(null)} />}
        </div>
      )}
    </>
  );
}
