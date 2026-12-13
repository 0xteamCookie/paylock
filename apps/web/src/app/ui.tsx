import { useEffect, useState, type ReactNode } from 'react';
import type { DecisionKind, RunStatus } from '../lib/types';
import { Link, navigate } from '../lib/router';

export function Head({ crumbs, title, sub, acts }: { crumbs: [string, string?][]; title: ReactNode; sub?: ReactNode; acts?: ReactNode }) {
  return (
    <>
      <div className="crumb">
        {crumbs.map(([label, to], i) => (
          <span key={i} style={{ display: 'contents' }}>
            {i > 0 && <span aria-hidden>/</span>}
            {to ? <Link to={to}>{label}</Link> : <span>{label}</span>}
          </span>
        ))}
      </div>
      <div className="ph">
        <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
        {acts && <div className="acts">{acts}</div>}
      </div>
    </>
  );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [NoInfer<T>, string, number?][]; onChange: (v: NoInfer<T>) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text, n]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}{n !== undefined && <span className="n">{n}</span>}
        </button>
      ))}
    </div>
  );
}

export function SettingsTabs({ value }: { value: 'workspace' | 'people' }) {
  return <Seg label="Settings sections" value={value} options={[['workspace', 'Workspace'], ['people', 'People']]} onChange={(v) => navigate(v === 'people' ? '/app/settings/people' : '/app/settings')} />;
}

export function Search({ value, onChange, placeholder }: { value: string; onChange(v: string): void; placeholder: string }) {
  return (
    <span className="srch">
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="none" stroke="#000" strokeWidth="1.5" /><path d="m11 11 4 4" stroke="#000" strokeWidth="1.5" /></svg>
      <input className="inp" type="search" value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} />
    </span>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;
}

export function Skeleton({ lines = 6 }: { lines?: number }) {
  return <div className="pb" aria-busy="true" aria-label="Loading">{Array.from({ length: lines }, (_, i) => <span key={i} className="sk" style={{ width: `${70 + ((i * 37) % 30)}%` }} />)}</div>;
}

export function LoadError({ error, retry }: { error: string; retry(): void }) {
  return (
    <div className="banner" role="alert" style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <span><b>Could not load this.</b> {error}</span>
      <button className="b" onClick={retry}>Try again</button>
    </div>
  );
}

const RUN_ST: Record<RunStatus, [string, string]> = {
  running: ['ru', 'Running'],
  awaiting_approval: ['aw', 'Awaiting approval'],
  approved: ['ok', 'Approved'],
  rejected: ['no', 'Rejected'],
  finalised_by_watchdog: ['wt', 'Watchdog finalised'],
  failed: ['no', 'Failed'],
};
export const RunChip = ({ s }: { s: RunStatus }) => <span className={`st ${RUN_ST[s][0]}`}>{RUN_ST[s][1]}</span>;
export const St = ({ k, children }: { k: string; children: ReactNode }) => <span className={`st ${k}`}>{children}</span>;

const DCLS: Record<DecisionKind, string> = { RELEASE: 'REL', ADJUST: 'ADJ', HOLD: 'HOLD' };
export const DChip = ({ d }: { d: DecisionKind }) => <span className={`chip ${DCLS[d]}`}>{d}</span>;

export function DBar({ c }: { c: { release: number; adjust: number; hold: number } }) {
  const n = c.release + c.adjust + c.hold || 1;
  return (
    <>
      <div className="dbar" aria-hidden="true">
        <i style={{ width: `${(c.release / n) * 100}%`, background: 'var(--rel)' }} />
        <i style={{ width: `${(c.adjust / n) * 100}%`, background: 'var(--adj)' }} />
        <i style={{ width: `${(c.hold / n) * 100}%`, background: 'var(--hold)' }} />
      </div>
      <div className="dcount"><span>{c.release} rel</span><span>{c.adjust} adj</span><span>{c.hold} hold</span></div>
    </>
  );
}

/** A tagbar like the mockup: "::" label, optional right-hand note. */
export const TagBar = ({ children, em, right }: { children: ReactNode; em?: ReactNode; right?: ReactNode }) => (
  <div className="tagbar"><span>{children}</span>{em && <em>{em}</em>}{right}</div>
);

const TOAST = 'paylock:toast';
export function toast(msg: string): void {
  window.dispatchEvent(new CustomEvent(TOAST, { detail: msg }));
}
export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const h = (e: Event) => { setMsg((e as CustomEvent<string>).detail); clearTimeout(t); t = setTimeout(() => setMsg(null), 3600); };
    window.addEventListener(TOAST, h);
    return () => { window.removeEventListener(TOAST, h); clearTimeout(t); };
  }, []);
  return <div className="toast" role="status" aria-live="polite" hidden={!msg}>{msg}</div>;
}

/** Highlights each quote inside a text block. */
export function Marked({ text, marks }: { text: string; marks: string[] }) {
  const qs = marks.filter((m) => m && text.includes(m));
  if (!qs.length) return <>{text}</>;
  const re = new RegExp(`(${qs.map((q) => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return <>{text.split(re).map((part, i) => (qs.includes(part) ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>))}</>;
}
