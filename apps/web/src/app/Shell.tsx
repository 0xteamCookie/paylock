import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Banner, Button, Menu, Skeleton, toast, type MenuItem } from '../components';
import { useAnchored } from '../components/floating';
import { useOutside } from '../components/util';
import { api } from '../lib/api';
import { errText } from '../lib/errors';
import { useEventsStatus, useInvalidation, useWorkspaceEvent, type ListName } from '../lib/events';
import { dateTime } from '../lib/format';
import { useLoad, changed } from '../lib/load';
import { Link, match, navigate, usePath } from '../lib/router';
import type { Notice } from '../lib/types';
import { NewRunHost, openNewRun } from './NewRunDialog';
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

interface Page<T> { items: T[]; nextCursor: string | null; total?: number }
async function getPage<T>(path: string, signal?: AbortSignal): Promise<Page<T>> {
  const res = await fetch(`/api${path}`, { signal });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as Page<T>;
}

/** Row count for a filtered list, refreshed when the server says the list changed. */
function useTotal(path: string, list: ListName): number {
  const v = useInvalidation(list);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    getPage<unknown>(`${path}${path.includes('?') ? '&' : '?'}limit=1`, ctl.signal).then((p) => setN(p.total ?? p.items.length), () => undefined);
    return () => ctl.abort();
  }, [path, v]);
  return n;
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const h = () => setOn(m.matches);
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, [query]);
  return on;
}

const PAGE = 20;

function Bell() {
  const v = useInvalidation('notifications');
  const unread = useTotal('/notifications?unread=true', 'notifications');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notice[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const fl = useAnchored(open, 'bottom-start', { gap: 6 });

  const close = useCallback((refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); }, []);
  useOutside(open, useCallback(() => [btn.current, fl.refs.floating.current], [fl.refs.floating]), () => close(false));

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    getPage<Notice>(`/notifications?limit=${PAGE}`, ctl.signal)
      .then((p) => { setItems(p.items); setNext(p.nextCursor); setState('ready'); }, (e: unknown) => { if (!ctl.signal.aborted) { setState('error'); console.error(e); } });
    return () => ctl.abort();
  }, [open, v]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, close]);

  useWorkspaceEvent('notification', (e) => {
    const n = e.notice;
    toast.info(n.title, n.runId ? { action: { label: 'Open', onClick: () => navigate(`/app/runs/${n.runId}`) } } : undefined);
  });

  const loadMore = async () => {
    if (!next) return;
    setMore(true);
    try {
      const p = await getPage<Notice>(`/notifications?limit=${PAGE}&cursor=${encodeURIComponent(next)}`);
      setItems((l) => [...l, ...p.items]); setNext(p.nextCursor);
    } catch (e) { toast.error(`Could not load more: ${errText(e)}`); }
    setMore(false);
  };

  const markRead = async (ids: string[]) => {
    setItems((l) => l.map((n) => (ids.includes(n.id) ? { ...n, read: true } : n)));
    try { await Promise.all(ids.map((id) => api.readNotification(id))); } catch (e) { toast.error(`Could not mark as read: ${errText(e)}`); }
    changed();
  };

  const go = (n: Notice) => {
    close(false);
    if (!n.read) void markRead([n.id]);
    if (n.runId) navigate(`/app/runs/${n.runId}`);
    else if (n.vendorId) navigate(`/app/vendors?v=${n.vendorId}`);
  };

  const unreadIds = items.filter((n) => !n.read).map((n) => n.id);

  return (
    <>
      <button ref={(el) => { btn.current = el; fl.refs.setReference(el); }} className="bell" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5a5 5 0 0 0-5 5v3.2L3.5 14h13L15 10.7V7.5a5 5 0 0 0-5-5Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M8 16.2a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        {unread > 0 && <span className="bell-n">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && createPortal(
        <div ref={fl.refs.setFloating} style={fl.floatingStyles} className="ui-pop notes" role="dialog" aria-label="Notifications">
          <div className="tagbar">
            <span>Notifications</span>
            {unreadIds.length > 0 && <Button size="sm" variant="ghost" onClick={() => void markRead(unreadIds)}>Mark all read</Button>}
          </div>
          {state === 'loading' && <Skeleton lines={4} />}
          {state === 'error' && <Banner tone="error" title="Could not load notifications." onRetry={() => setOpen(false)} retryLabel="Close" />}
          {state === 'ready' && items.length === 0 && <div className="empty"><h3>Nothing yet.</h3><p>You are told here, and by email, when a run is ready to sign or a vendor is flagged.</p></div>}
          {state === 'ready' && items.length > 0 && (
            <ul>
              {items.map((n) => (
                <li key={n.id}>
                  <button type="button" className={n.read ? 'read' : ''} data-autofocus={n === items[0] ? '' : undefined} onClick={() => go(n)}>
                    <b>{n.title}{!n.read && <span className="sr"> (unread)</span>}</b>
                    <span className="nb">{n.body}</span>
                    <span className="nm1">{dateTime(n.at)} · {n.channels.map((c) => (c === 'in_app' ? 'in app' : c)).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {state === 'ready' && next && <div className="notes-more"><Button size="sm" block loading={more} onClick={() => void loadMore()}>Show older</Button></div>}
        </div>,
        document.body,
      )}
    </>
  );
}

function AccountMenu({ compact }: { compact: boolean }) {
  const me = useLoad(() => api.me(), []);
  if (!me.data) return null;
  const items: MenuItem[] = [
    { label: me.data.name, hint: me.data.email, disabled: true, onSelect: () => undefined },
    { label: 'Role', hint: me.data.role, disabled: true, onSelect: () => undefined },
    'separator',
    { label: 'Sign out', onSelect: () => { void api.signOut().then(() => changed(), (e: unknown) => toast.error(`Could not sign out: ${errText(e)}`)); } },
  ];
  return compact
    ? <Menu icon label={`Account, ${me.data.name}`} align="end" items={items} />
    : <Menu label={me.data.name} items={items} variant="ghost" className="acct" />;
}

export function Shell() {
  const full = usePath();
  const path = full.split('?')[0]!;
  const { section, title, el } = route(path);
  const mobile = useMedia('(max-width: 900px)');
  const { status } = useEventsStatus();
  const ws = useLoad(() => api.getWorkspace(), []);
  const pending = useTotal('/approvals?status=pending', 'approvals');
  const flagged = useTotal('/inbox?flagged=true', 'inbox');
  const down = status === 'down' || (!!ws.error && !ws.data);
  const retry = () => { ws.reload(); changed(); };

  useEffect(() => { document.title = `Paylock: ${title}`; }, [title]);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.focus({ preventScroll: true }); }, [path]);

  const counts: Partial<Record<Section, number>> = { Approvals: pending, Inbox: flagged };
  const w = ws.data;
  const navItems: MenuItem[] = NAV.map(([label, to]) => ({ label, hint: counts[label] ? String(counts[label]) : undefined, onSelect: () => navigate(to) }));

  return (
    <div id="appview">
      <div className="ash">
        <aside className="aside" aria-label="App navigation">
          <div className="arow">
            <Link className="logo" to="/"><AppLogo />Paylock</Link>
            <Bell />
          </div>
          <div className="nr"><Button variant="primary" block onClick={() => openNewRun()}>New run</Button></div>
          {mobile ? (
            <div className="mnav">
              <Menu label={`${section}${counts[section] ? ` (${counts[section]})` : ''}`} items={navItems} className="mnav-pick" />
              <AccountMenu compact />
            </div>
          ) : (
            <nav className="anav">
              {NAV.map(([label, to]) => (
                <Link key={label} to={to} className={section === label ? 'on' : ''} aria-current={section === label ? 'page' : undefined}>
                  {label}{(counts[label] ?? 0) > 0 && <span className="ct">{counts[label]}</span>}
                </Link>
              ))}
            </nav>
          )}
          <div className="afoot">
            <b>{w?.name ?? 'Workspace'}</b>
            {w && <span className="k">Home country {w.homeCountry}{w.countryPacks.length ? `, ${w.countryPacks.join(', ')} pack` : ''}</span>}
            {w?.demo && <span className="k">Demo workspace</span>}
            {!mobile && <AccountMenu compact={false} />}
            <Link to="/">Back to site</Link>
          </div>
        </aside>
        <main className="amain" ref={main} tabIndex={-1}>
          {down && <Banner tone="warn" title="Paylock cannot reach its server." onRetry={retry}>Nothing is lost. What you see may be out of date until it is back.</Banner>}
          {el}
        </main>
        <NewRunHost />
      </div>
    </div>
  );
}
