import { useEffect, useRef, useState, type ReactElement } from 'react';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';
import { useLoad, changed } from '../lib/load';
import { Link, match, navigate, usePath } from '../lib/router';
import { pendingApprovals, useSessions } from '../lib/sessions';
import type { Notice } from '../lib/types';
import { Approvals } from './screens/Approvals';
import { Audit } from './screens/Audit';
import { Connect } from './screens/Connect';
import { Inbox } from './screens/Inbox';
import { Payouts } from './screens/Payouts';
import { RunReview } from './screens/RunReview';
import { Runs } from './screens/Runs';
import { People } from './screens/People';
import { Settings } from './screens/Settings';
import { Vendors } from './screens/Vendors';
import { Toaster } from './ui';

export const AppLogo = () => (
  <svg viewBox="0 0 26 26" aria-hidden="true"><path d="M13 2 23 7.5 13 13 3 7.5z" fill="#a3b2ff" /><path d="M13 13v11L3 18.5v-11z" fill="#2340ff" /><path d="M13 13v11l10-5.5v-11z" fill="#1428b8" /></svg>
);

type Section = 'Runs' | 'Inbox' | 'Approvals' | 'Vendors' | 'Payouts' | 'Audit' | 'Settings';
const NAV: [Section, string][] = [
  ['Runs', '/app/runs'], ['Inbox', '/app/inbox'], ['Approvals', '/app/approvals'], ['Vendors', '/app/vendors'],
  ['Payouts', '/app/payouts'], ['Audit', '/app/audit'], ['Settings', '/app/settings'],
];

function route(path: string): { section: Section; title: string; el: ReactElement } {
  const run = match('/app/runs/:id', path);
  if (run) return { section: 'Runs', title: 'Run review', el: <RunReview key={run.id} id={run.id!} /> };
  switch (path.replace(/\/+$/, '')) {
    case '/app/new': return { section: 'Runs', title: 'Connect and run', el: <Connect /> };
    case '/app/inbox': return { section: 'Inbox', title: 'Inbox', el: <Inbox /> };
    case '/app/approvals': return { section: 'Approvals', title: 'Approvals', el: <Approvals /> };
    case '/app/vendors': return { section: 'Vendors', title: 'Vendors', el: <Vendors /> };
    case '/app/payouts': return { section: 'Payouts', title: 'Payouts', el: <Payouts /> };
    case '/app/audit': return { section: 'Audit', title: 'Audit', el: <Audit /> };
    case '/app/settings/people': return { section: 'Settings', title: 'People', el: <People /> };
    case '/app/settings': return { section: 'Settings', title: 'Settings', el: <Settings /> };
    default: return { section: 'Runs', title: 'Runs', el: <Runs /> };
  }
}

function Bell() {
  const notes = useLoad(() => api.listNotifications(), [], 20000);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = notes.data ?? [];
  const unread = list.filter((n) => !n.read).length;

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', key);
    window.addEventListener('mousedown', click);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('mousedown', click); };
  }, [open]);

  const go = async (n: Notice) => {
    setOpen(false);
    if (!n.read) { await api.readNotification(n.id).catch(() => undefined); changed(); }
    if (n.runId) navigate(`/app/runs/${n.runId}`);
    else if (n.vendorId) navigate(`/app/vendors?v=${n.vendorId}`);
  };

  return (
    <>
      <button ref={btn} className="bell" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5a5 5 0 0 0-5 5v3.2L3.5 14h13L15 10.7V7.5a5 5 0 0 0-5-5Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M8 16.2a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        {unread > 0 && <span className="bell-n">{unread}</span>}
      </button>
      {open && (
        <div ref={box} className="pn notes" role="dialog" aria-label="Notifications">
          <div className="tagbar"><span>Notifications</span><em>{unread} unread</em></div>
          {notes.error && <p className="err pb">{notes.error}</p>}
          {list.length === 0 && !notes.error && <div className="empty"><h3>Nothing yet.</h3><p>You are told here, and by email, when a run is ready to sign or a vendor is flagged.</p></div>}
          <ul>
            {list.map((n) => (
              <li key={n.id}>
                <button className={n.read ? 'read' : ''} onClick={() => void go(n)}>
                  <b>{n.title}</b>
                  <span className="nb">{n.body}</span>
                  <span className="nm1">{dateTime(n.at)} · {n.channels.map((c) => (c === 'in_app' ? 'in app' : c)).join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function Shell() {
  const full = usePath();
  const path = full.split('?')[0]!;
  const { section, title, el } = route(path);
  const { sessions, watch } = useSessions();
  const ws = useLoad(() => api.getWorkspace(), []);
  const active = useLoad(() => api.listRuns(), [], 15000);
  const inbox = useLoad(() => api.listInbox(), [], 30000);
  const me = useLoad(() => api.me(), []);
  const down = (ws.error && !ws.data) || (active.error && !active.data);
  const retry = () => { ws.reload(); active.reload(); me.reload(); changed(); };

  // Watch every run that may be waiting for a signature, so approvals show up wherever you are.
  useEffect(() => {
    for (const r of active.data ?? []) if (r.status === 'running' || r.status === 'awaiting_approval') watch(r.id);
  }, [active.data, watch]);

  useEffect(() => { document.title = `Paylock: ${title}`; }, [title]);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.focus({ preventScroll: true }); }, [path]);

  const pending = Object.values(sessions).reduce((n, s) => n + pendingApprovals(s).length, 0);
  const flagged = (inbox.data ?? []).filter((m) => m.action === 'vendor_flagged').length;
  const counts: Partial<Record<Section, number>> = { Approvals: pending, Inbox: flagged };
  const w = ws.data;

  return (
    <div id="appview">
      <div className="ash">
        <aside className="aside" aria-label="App navigation">
          <div className="arow">
            <Link className="logo" to="/"><AppLogo />Paylock</Link>
            <Bell />
          </div>
          <div className="nr"><Link className="b pri wide" to="/app/new">New run</Link></div>
          <nav className="anav">
            {NAV.map(([label, to]) => (
              <Link key={label} to={to} className={section === label ? 'on' : ''} aria-current={section === label ? 'page' : undefined}>
                {label}{(counts[label] ?? 0) > 0 && <span className="ct">{counts[label]}</span>}
              </Link>
            ))}
          </nav>
          <div className="afoot">
            <b>{w?.name ?? 'Workspace'}</b>
            {me.data && <span className="k">{me.data.name}</span>}
            {w && <span className="k">Home country {w.homeCountry}{w.countryPacks.length ? `, ${w.countryPacks.join(', ')} pack` : ''}</span>}
            {w?.demo && <span className="k">Demo workspace</span>}
            {me.data && <span className="k">{me.data.role}</span>}
            <button className="lnk" style={{ textAlign: 'left', marginTop: 8, font: '500 11px var(--mono)', letterSpacing: '.04em', textTransform: 'uppercase' }} onClick={() => void api.signOut().then(() => changed(), () => changed())}>Sign out</button>
            <Link to="/">Back to site</Link>
          </div>
        </aside>
        <main className="amain" ref={main} tabIndex={-1}>
          {down && (
            <div className="banner" role="alert" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span><b>Paylock cannot reach its server.</b> Nothing is lost. What you see may be out of date until it is back.</span>
              <button className="b" onClick={retry}>Try again</button>
            </div>
          )}
          {el}
        </main>
      </div>
      <Toaster />
    </div>
  );
}
