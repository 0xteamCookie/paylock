/**
 * Toasts. ToastProvider is mounted once in App; call toast from anywhere.
 *   toast.success('Run approved');
 *   toast.error('Could not save', { action: { label: 'Retry', onClick: save } });
 *   toast.info('Copied', { duration: 2000 });  const id = toast.info(...); toast.dismiss(id);
 *   await toast.promise(api.approve(id), { loading: 'Approving', success: 'Approved', error: (e) => `Could not approve: ${e}` });
 *   Success, info and loading announce politely; errors assertively. Timers pause on hover and focus.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconClose } from './icons';
import { Spinner } from './Spinner';
import { cx } from './util';

export type ToastTone = 'success' | 'error' | 'info' | 'loading';
export interface ToastOptions { action?: { label: string; onClick: () => void }; duration?: number; id?: string }
interface Item extends ToastOptions { id: string; tone: ToastTone; message: ReactNode }

const MAX = 4;
let items: Item[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let seq = 0;

function push(tone: ToastTone, message: ReactNode, o: ToastOptions = {}): string {
  const id = o.id ?? `t${++seq}`;
  items = [...items.filter((t) => t.id !== id), { ...o, id, tone, message }].slice(-MAX);
  emit();
  return id;
}

export const toast = {
  success: (m: ReactNode, o?: ToastOptions) => push('success', m, o),
  error: (m: ReactNode, o?: ToastOptions) => push('error', m, o),
  info: (m: ReactNode, o?: ToastOptions) => push('info', m, o),
  dismiss: (id?: string) => { items = id ? items.filter((t) => t.id !== id) : []; emit(); },
  /** Shows a loading toast, then swaps it in place for success or error. Returns the original promise. */
  promise<T>(p: Promise<T>, m: { loading: ReactNode; success: ReactNode | ((v: T) => ReactNode); error: ReactNode | ((e: unknown) => ReactNode) }, o: ToastOptions = {}): Promise<T> {
    const id = push('loading', m.loading, { ...o, duration: Infinity });
    p.then(
      (v) => push('success', typeof m.success === 'function' ? m.success(v) : m.success, { ...o, id }),
      (e: unknown) => push('error', typeof m.error === 'function' ? m.error(e instanceof Error ? e.message : e) : m.error, { ...o, id }),
    );
    return p;
  },
};

export const useToast = () => toast;

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snap = () => items;

export function ToastProvider({ children }: { children?: ReactNode }) {
  const list = useSyncExternalStore(subscribe, snap, snap);
  const [paused, setPaused] = useState(false);
  const polite = list.filter((t) => t.tone !== 'error');
  const loud = list.filter((t) => t.tone === 'error');
  const region = (
    <div className="ui-toasts" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPaused(false); }}>
      <div role="status" aria-live="polite" aria-atomic="false" className="ui-toasts-col">
        {polite.map((t) => <ToastCard key={`${t.id}:${t.tone}`} t={t} paused={paused} />)}
      </div>
      <div role="alert" aria-live="assertive" aria-atomic="false" className="ui-toasts-col">
        {loud.map((t) => <ToastCard key={`${t.id}:${t.tone}`} t={t} paused={paused} />)}
      </div>
    </div>
  );
  return <>{children}{typeof document === 'undefined' ? null : createPortal(region, document.body)}</>;
}

const LABEL: Record<ToastTone, string> = { success: 'Done', error: 'Error', info: 'Note', loading: 'Working' };

function ToastCard({ t, paused }: { t: Item; paused: boolean }) {
  const total = t.duration ?? (t.tone === 'error' ? 8000 : t.action ? 8000 : 5000);
  const left = useRef(total);
  useEffect(() => {
    if (paused || total === Infinity) return;
    const start = Date.now();
    const timer = setTimeout(() => toast.dismiss(t.id), left.current);
    return () => { clearTimeout(timer); left.current -= Date.now() - start; };
  }, [paused, total, t.id]);
  return (
    <div className={cx('ui-toast', `is-${t.tone}`)}>
      <span className="ui-toast-tag">{t.tone === 'loading' && <Spinner size="sm" label="" />}{LABEL[t.tone]}</span>
      <div className="ui-toast-m">{t.message}</div>
      {t.action && <button type="button" className="ui-toast-act" onClick={() => { t.action!.onClick(); toast.dismiss(t.id); }}>{t.action.label}</button>}
      <button type="button" className="ui-toast-x" aria-label="Dismiss" onClick={() => toast.dismiss(t.id)}><IconClose /></button>
    </div>
  );
}
