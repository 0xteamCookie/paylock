import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { api } from './api';
import { NoSession, errText } from './errors';
import { changed } from './load';
import { initialRun, reduce, type Action, type RunState } from './run';
import type { Signer, StartOptions } from './types';

interface Ctx {
  sessions: Record<string, RunState>;
  /** Opens the run's event stream once; the server replays earlier events first. */
  watch(runId: string): void;
  start(opts: StartOptions): Promise<string | undefined>;
  decide(runId: string, toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<DecideResult>;
}

/** What the server said to a decision. awaitingSecond: the first of two signatures was recorded. */
export type DecideResult = { ok: true; awaitingSecond?: boolean; firstSigner?: Signer } | { ok: false; error: string };

type Act = { runId: string; a: Action };
function reduceAll(s: Record<string, RunState>, { runId, a }: Act): Record<string, RunState> {
  const next = reduce(s[runId] ?? initialRun, a);
  return next === s[runId] ? s : { ...s, [runId]: next };
}

const SessionCtx = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [sessions, dispatch] = useReducer(reduceAll, {});
  const streams = useRef(new Map<string, AbortController>());

  const watch = useCallback((runId: string) => {
    if (streams.current.has(runId)) return;
    const ctl = new AbortController();
    streams.current.set(runId, ctl);
    dispatch({ runId, a: { t: 'watch' } });
    api.openEvents(runId, (ev) => {
      dispatch({ runId, a: { t: 'event', ev, now: Date.now() } });
      if (ev.kind === 'done' || ev.kind === 'approval') changed();
    }, ctl.signal).catch((e: unknown) => {
      if (ctl.signal.aborted) return;
      if (e instanceof NoSession) dispatch({ runId, a: { t: 'nosession' } });
      else dispatch({ runId, a: { t: 'error', msg: errText(e) } });
      streams.current.delete(runId);
    });
  }, []);

  const start = useCallback(async (opts: StartOptions) => {
    const started = await api.startRun(opts);
    dispatch({ runId: started.runId, a: { t: 'started', run: started, now: Date.now() } });
    watch(started.runId);
    changed();
    return started.runId;
  }, [watch]);

  const decide = useCallback(async (runId: string, toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<DecideResult> => {
    dispatch({ runId, a: { t: 'approval', id: toolCallId, state: 'sending', ...(reason ? { reason } : {}) } });
    try {
      const r = await api.approve(runId, toolCallId, decision, reason);
      if (r.awaitingSecond) {
        dispatch({ runId, a: { t: 'approval', id: toolCallId, state: 'pending', ...(r.firstSigner ? { firstSigner: r.firstSigner } : {}) } });
        changed();
        return { ok: true, awaitingSecond: true, ...(r.firstSigner ? { firstSigner: r.firstSigner } : {}) };
      }
      dispatch({ runId, a: { t: 'approval', id: toolCallId, state: decision === 'allow' ? 'allowed' : 'denied', ...(reason ? { reason } : {}), now: Date.now() } });
      changed();
      return { ok: true };
    } catch (e) {
      const error = errText(e);
      dispatch({ runId, a: { t: 'approval', id: toolCallId, state: 'pending', error } });
      return { ok: false, error };
    }
  }, []);

  useEffect(() => {
    const m = streams.current;
    return () => { for (const c of m.values()) c.abort(); m.clear(); };
  }, []);

  const value = useMemo(() => ({ sessions, watch, start, decide }), [sessions, watch, start, decide]);
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export function useSessions(): Ctx {
  const c = useContext(SessionCtx);
  if (!c) throw new Error('SessionProvider missing');
  return c;
}

/** The session for one run, watched while the component is mounted. */
export function useSession(runId: string | undefined): RunState {
  const { sessions, watch } = useSessions();
  useEffect(() => { if (runId) watch(runId); }, [runId, watch]);
  return (runId && sessions[runId]) || initialRun;
}

export const pendingApprovals = (s: RunState) => s.approvals.filter((a) => a.state === 'pending' || a.state === 'sending');
