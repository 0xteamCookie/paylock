/**
 * One shared workspace event stream (GET /api/events). The shell mounts <EventsProvider> once, after sign-in.
 * Screens never open their own stream for lists; the run-review screen keeps /runs/:id/events for its replay.
 *
 *   useWorkspaceEvent('approval.changed', (e) => ...)   // run a handler for one event type
 *   useWorkspaceEvent('run.event', (e) => e.runId === id && ...)
 *   const v = useInvalidation('runs');                   // number, bumps on 'runs.changed' and after every reconnect
 *   usePaginatedQuery(fetchPage, { deps: [filter, v] });  // or useEffect(load, [v]) / key={v}
 *   const { status } = useEventsStatus();                // 'connecting' | 'live' | 'down'
 *
 * Event types: hello, run.event {runId,event}, approval.changed {approval}, notification {notice},
 * and '<list>.changed' for runs, payouts, audit, approvals, vendors, inbox, notifications.
 * Handlers always see the latest closure, so no need to memoise them. Event payloads are untyped (unknown fields).
 * The server has no replay: after a reconnect every list invalidation bumps once, so refetch on `useInvalidation`.
 * Legacy useLoad screens are refreshed too: any '<list>.changed' (debounced) and every reconnect fires load.ts changed().
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { changed } from './load';

export type ListName = 'runs' | 'payouts' | 'audit' | 'approvals' | 'vendors' | 'inbox' | 'notifications';
export type WorkspaceEvent =
  | { type: 'hello' }
  | { type: 'run.event'; runId: string; event: { kind: string; [k: string]: unknown } }
  | { type: 'approval.changed'; approval: { runId: string; toolCallId: string; status: string; [k: string]: unknown } }
  | { type: 'notification'; notice: { id: string; title: string; body: string; runId?: string; vendorId?: string; [k: string]: unknown } }
  | { type: `${ListName}.changed` };
type EventType = WorkspaceEvent['type'];
type Of<T extends EventType> = Extract<WorkspaceEvent, { type: T }>;
export type StreamStatus = 'connecting' | 'live' | 'down';

const LISTS: ListName[] = ['runs', 'payouts', 'audit', 'approvals', 'vendors', 'inbox', 'notifications'];
const STALL_MS = 70_000;
const MIN_BACKOFF = 1000;
const MAX_BACKOFF = 30_000;

interface Ctx {
  status: StreamStatus;
  versions: Record<ListName, number>;
  subscribe(type: EventType, fn: (e: WorkspaceEvent) => void): () => void;
}
const EventsCtx = createContext<Ctx | null>(null);
const zero = Object.fromEntries(LISTS.map((l) => [l, 0])) as Record<ListName, number>;

function frames(buf: string): { events: WorkspaceEvent[]; rest: string } {
  const events: WorkspaceEvent[] = [];
  let idx: number;
  while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
    const frame = buf.slice(0, idx);
    buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
    const data = frame.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart());
    if (!data.length) continue;
    try {
      const e = JSON.parse(data.join('\n')) as WorkspaceEvent;
      if (e && typeof e.type === 'string') events.push(e);
    } catch { /* keep-alives and junk */ }
  }
  return { events, rest: buf };
}

export function EventsProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const [versions, setVersions] = useState(zero);
  const subs = useRef(new Map<EventType, Set<(e: WorkspaceEvent) => void>>());

  const subscribe = useMemo(() => (type: EventType, fn: (e: WorkspaceEvent) => void) => {
    let set = subs.current.get(type);
    if (!set) subs.current.set(type, (set = new Set()));
    set.add(fn);
    return () => { set.delete(fn); };
  }, []);

  useEffect(() => {
    let stop = false;
    let ctl: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let backoff = MIN_BACKOFF;
    let seen = false;

    const bump = (lists: ListName[]) => setVersions((v) => {
      const n = { ...v };
      for (const l of lists) n[l] = v[l] + 1;
      return n;
    });
    const legacy = () => { clearTimeout(debounce); debounce = setTimeout(changed, 300); };

    const dispatch = (e: WorkspaceEvent) => {
      if (e.type === 'hello') {
        setStatus('live');
        backoff = MIN_BACKOFF;
        if (seen) { bump(LISTS); legacy(); }
        seen = true;
      } else if (e.type.endsWith('.changed')) {
        bump([e.type.slice(0, -8) as ListName]);
        legacy();
      }
      for (const f of subs.current.get(e.type) ?? []) {
        try { f(e); } catch (x) { console.error(x); }
      }
    };

    const connect = async () => {
      ctl = new AbortController();
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => ctl?.abort(), STALL_MS); };
      try {
        arm();
        const res = await fetch('/api/events', { signal: ctl.signal, headers: { accept: 'text/event-stream' } });
        if (res.status === 401 || res.status === 403) { stop = true; changed(); return; }
        if (!res.ok || !res.body) throw new Error(`events ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          const out = frames(buf + dec.decode(value, { stream: true }));
          buf = out.rest;
          for (const e of out.events) dispatch(e);
        }
      } catch { /* retry below */ } finally { clearTimeout(watchdog); }
      if (stop) return;
      setStatus('down');
      const wait = backoff * (0.7 + Math.random() * 0.6);
      backoff = Math.min(backoff * 2, MAX_BACKOFF);
      timer = setTimeout(() => { timer = undefined; if (!stop) { setStatus('connecting'); void connect(); } }, wait);
    };

    void connect();
    const online = () => { if (!stop && timer) { clearTimeout(timer); timer = undefined; backoff = MIN_BACKOFF; setStatus('connecting'); void connect(); } };
    window.addEventListener('online', online);
    return () => {
      stop = true;
      clearTimeout(timer); clearTimeout(debounce);
      ctl?.abort();
      window.removeEventListener('online', online);
    };
  }, []);

  const value = useMemo(() => ({ status, versions, subscribe }), [status, versions, subscribe]);
  return <EventsCtx.Provider value={value}>{children}</EventsCtx.Provider>;
}

function useEvents(): Ctx {
  const c = useContext(EventsCtx);
  if (!c) throw new Error('EventsProvider missing');
  return c;
}

export function useWorkspaceEvent<T extends EventType>(type: T, handler: (e: Of<T>) => void): void {
  const { subscribe } = useEvents();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe(type, (e) => ref.current(e as Of<T>)), [subscribe, type]);
}

export function useInvalidation(list: ListName): number {
  return useEvents().versions[list];
}

export function useEventsStatus(): { status: StreamStatus } {
  return { status: useEvents().status };
}
