import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { api } from './api';
import { initialRun, reduce, type RunState } from './run';

interface Ctx {
  run: RunState;
  start(caseDir: string, model?: string): Promise<void>;
  decide(toolCallId: string, decision: 'allow' | 'deny', reason?: string): Promise<void>;
  refreshResult(): Promise<void>;
}

const RunCtx = createContext<Ctx | null>(null);

export function RunProvider({ children }: { children: ReactNode }) {
  const [run, dispatch] = useReducer(reduce, initialRun);
  const abort = useRef<AbortController | null>(null);
  const runId = run.started?.runId;

  const refreshResult = useCallback(async () => {
    if (!runId) return;
    try { dispatch({ t: 'result', r: await api.getResult(runId) }); } catch { /* result may not exist yet */ }
  }, [runId]);

  const start = useCallback(async (caseDir: string, model?: string) => {
    abort.current?.abort();
    dispatch({ t: 'starting', caseDir });
    try {
      const started = await api.startRun(caseDir, model);
      dispatch({ t: 'started', run: started, now: Date.now() });
      const ctl = new AbortController();
      abort.current = ctl;
      api.openEvents(started.runId, (ev) => dispatch({ t: 'event', ev, now: Date.now() }), ctl.signal)
        .catch((e: unknown) => { if (!ctl.signal.aborted) dispatch({ t: 'error', msg: e instanceof Error ? e.message : String(e) }); });
    } catch (e) {
      dispatch({ t: 'error', msg: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const decide = useCallback(async (toolCallId: string, decision: 'allow' | 'deny', reason?: string) => {
    if (!runId) return;
    dispatch({ t: 'approval', id: toolCallId, state: 'sending', ...(reason ? { reason } : {}) });
    try {
      await api.approve(runId, toolCallId, decision, reason);
      dispatch({ t: 'approval', id: toolCallId, state: decision === 'allow' ? 'allowed' : 'denied', ...(reason ? { reason } : {}), now: Date.now() });
    } catch (e) {
      dispatch({ t: 'approval', id: toolCallId, state: 'pending', error: e instanceof Error ? e.message : String(e) });
    }
  }, [runId]);

  // Refresh the result when something that changes it happens.
  const approvalKey = run.approvals.map((a) => `${a.id}:${a.state}`).join('|');
  const nTools = Object.values(run.lanes).reduce((n, l) => n + l.steps.filter((s) => s.status === 'done' && s.kind === 'tool').length, 0);
  useEffect(() => { void refreshResult(); }, [refreshResult, approvalKey, run.status, nTools]);
  useEffect(() => () => abort.current?.abort(), []);

  const value = useMemo(() => ({ run, start, decide, refreshResult }), [run, start, decide, refreshResult]);
  return <RunCtx.Provider value={value}>{children}</RunCtx.Provider>;
}

export function useRun(): Ctx {
  const c = useContext(RunCtx);
  if (!c) throw new Error('RunProvider missing');
  return c;
}
