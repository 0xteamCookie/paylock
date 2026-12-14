import type { ResultPayload, RunEvent, StartedRun } from './types';

export interface Step {
  id: string;
  kind: 'tool' | 'message' | 'approval';
  name: string;
  args?: string;
  status: 'running' | 'done' | 'error' | 'waiting';
  startedAt: number;
  endedAt?: number;
  summary?: string;
  text?: string;
  /** Arrival order across all lanes, so the session reads as one list. */
  seq: number;
}

export interface Lane {
  id: string;
  name: string;
  parent?: string;
  status: 'running' | 'done';
  startedAt: number;
  steps: Step[];
  seq: number;
}

export interface ApprovalCall {
  id: string; // tool call id, used when answering
  name: string;
  args: Record<string, unknown>;
  threadId: string;
  expiresAt?: string;
  state: 'pending' | 'sending' | 'allowed' | 'denied';
  reason?: string;
  error?: string;
  decidedAt?: number;
  /** Dual approval: the first person who signed. The release waits for a different approver. */
  firstSigner?: { name: string; email: string };
}

export interface RunState {
  status: 'idle' | 'starting' | 'running' | 'waiting' | 'done' | 'error';
  started?: StartedRun;
  caseDir?: string;
  startedAt?: number;
  endedAt?: number;
  lanes: Record<string, Lane>;
  laneOrder: string[];
  approvals: ApprovalCall[];
  cost: number;
  tokens: number;
  inputTokens?: number;
  outputTokens?: number;
  result: ResultPayload | null;
  error?: string;
  /** Next sequence number. */
  n: number;
  /** The server has no live session for this run (it finished before the API restarted). */
  noSession?: boolean;
}

export const initialRun: RunState = {
  status: 'idle', lanes: {}, laneOrder: [], approvals: [], cost: 0, tokens: 0, result: null, n: 0,
};

export type Action =
  | { t: 'reset' }
  | { t: 'starting'; caseDir: string }
  | { t: 'started'; run: StartedRun; now: number }
  | { t: 'event'; ev: RunEvent; now: number }
  | { t: 'result'; r: ResultPayload | null }
  | { t: 'error'; msg: string }
  | { t: 'watch' }
  | { t: 'nosession' }
  | { t: 'approval'; id: string; state: ApprovalCall['state']; reason?: string; error?: string; now?: number; firstSigner?: ApprovalCall['firstSigner'] };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const rec = (v: unknown): Record<string, unknown> => {
  if (v && typeof v === 'object') return v as Record<string, unknown>;
  if (typeof v === 'string') { try { const p: unknown = JSON.parse(v); if (p && typeof p === 'object') return p as Record<string, unknown>; } catch { /* plain string */ } }
  return {};
};

export function shortArgs(args: Record<string, unknown>): string {
  const parts = Object.entries(args).slice(0, 3).map(([k, v]) => {
    const t = typeof v === 'string' ? v : JSON.stringify(v);
    return `${k}=${t.length > 40 ? `${t.slice(0, 40)}...` : t}`;
  });
  return parts.join('  ');
}

function ensureLane(s: RunState, id: string, now: number, name?: string, parent?: string): RunState {
  const existing = s.lanes[id];
  if (existing) {
    if (name && existing.name !== name) return { ...s, lanes: { ...s.lanes, [id]: { ...existing, name, ...(parent ? { parent } : {}) } } };
    return s;
  }
  const lane: Lane = { id, name: name ?? (id === 'main' ? 'Paylock agent' : id), status: 'running', startedAt: now, steps: [], seq: s.n, ...(parent ? { parent } : {}) };
  return { ...s, n: s.n + 1, lanes: { ...s.lanes, [id]: lane }, laneOrder: [...s.laneOrder, id] };
}

function withLane(s: RunState, id: string, fn: (l: Lane) => Lane): RunState {
  const l = s.lanes[id];
  return l ? { ...s, lanes: { ...s.lanes, [id]: fn(l) } } : s;
}

function afterApprovalChange(s: RunState): RunState {
  if (s.status === 'done' || s.status === 'error') return s;
  return { ...s, status: s.approvals.some((a) => a.state === 'pending' || a.state === 'sending') ? 'waiting' : 'running' };
}

export function reduce(s: RunState, a: Action): RunState {
  switch (a.t) {
    case 'reset': return initialRun;
    case 'starting': return { ...initialRun, status: 'starting', caseDir: a.caseDir };
    case 'started': return { ...s, started: a.run, status: 'running', startedAt: a.now };
    case 'result': return a.r ? { ...s, result: a.r } : s;
    case 'error': return { ...s, status: 'error', error: a.msg, endedAt: s.endedAt ?? Date.now() };
    case 'watch': return s.status === 'idle' ? { ...s, status: 'starting' } : s;
    case 'nosession': return { ...s, noSession: true, status: s.status === 'starting' || s.status === 'idle' ? 'done' : s.status };
    case 'approval': {
      const approvals = s.approvals.map((x) => x.id === a.id
        ? { ...x, state: a.state, ...(a.reason !== undefined ? { reason: a.reason } : {}), error: a.error, ...(a.now ? { decidedAt: a.now } : {}), ...(a.firstSigner ? { firstSigner: a.firstSigner } : {}) }
        : x);
      return afterApprovalChange({ ...s, approvals });
    }
    case 'event': return numberSteps(applyEvent(s, a.ev, a.now));
  }
}

/** Gives new steps (seq -1) the next sequence numbers. */
function numberSteps(s: RunState): RunState {
  let n = s.n;
  let changed = false;
  const lanes: Record<string, Lane> = {};
  for (const [id, l] of Object.entries(s.lanes)) {
    if (l.steps.some((x) => x.seq < 0)) {
      changed = true;
      lanes[id] = { ...l, steps: l.steps.map((x) => (x.seq < 0 ? { ...x, seq: n++ } : x)) };
    } else lanes[id] = l;
  }
  return changed ? { ...s, lanes, n } : s;
}

function endSteps(l: Lane, now: number): Lane {
  return { ...l, steps: l.steps.map((x) => (x.status === 'running' ? { ...x, status: 'done' as const, endedAt: now } : x)) };
}

/** Folds one normalised RunEvent (see packages/agent/src/turnRunner.ts) into the run state. */
function applyEvent(s0: RunState, ev: RunEvent, now: number): RunState {
  if (ev.kind === 'runStart') return { ...s0, started: { runId: ev.runId, sessionId: ev.sessionId, sessionUrl: ev.sessionUrl, ...((ev.model ?? s0.started?.model) ? { model: ev.model ?? s0.started?.model } : {}) } };
  if (ev.kind === 'status') {
    if (s0.status === 'done' || s0.status === 'error') return s0;
    return { ...s0, status: ev.status === 'paused' || s0.approvals.some((a) => a.state === 'pending' || a.state === 'sending') ? 'waiting' : 'running' };
  }
  if (ev.kind === 'done') {
    let out: RunState = { ...s0, endedAt: now, status: ev.status === 'done' ? 'done' : 'error' };
    if (ev.status !== 'done') out.error = ev.message ?? (ev.status === 'cancelled' ? 'The run was cancelled.' : 'The run failed.');
    const m = ev.metrics;
    out = { ...out, cost: m?.costUsd ?? out.cost, tokens: m?.totalTokens ?? ((m?.inputTokens ?? 0) + (m?.outputTokens ?? 0) || out.tokens), ...(m?.inputTokens !== undefined ? { inputTokens: m.inputTokens } : {}), ...(m?.outputTokens !== undefined ? { outputTokens: m.outputTokens } : {}) };
    for (const id of out.laneOrder) out = withLane(out, id, (l) => ({ ...endSteps(l, now), status: 'done' }));
    return out;
  }

  if (ev.kind === 'approvalSigned') {
    return { ...s0, approvals: s0.approvals.map((x) => (x.id === ev.toolCallId ? { ...x, firstSigner: ev.signer } : x)) };
  }

  const thread = ev.threadId;
  let s = ensureLane(s0, thread, now);
  switch (ev.kind) {
    case 'approval': {
      if (s.approvals.some((x) => x.id === ev.toolCallId)) return s;
      const call: ApprovalCall = { id: ev.toolCallId, name: ev.name, args: rec(ev.args), threadId: thread, state: 'pending' };
      s = withLane(s, thread, (l) => ({
        ...l, steps: [...l.steps, { id: `ap-${call.id}`, kind: 'approval', name: call.name, status: 'waiting', startedAt: now, seq: -1 }],
      }));
      return afterApprovalChange({ ...s, approvals: [...s.approvals, call] });
    }
    case 'toolCall':
      return withLane(s, thread, (l) => {
        const steps = l.steps.map((x) => (x.kind === 'message' && x.status === 'running' ? { ...x, status: 'done' as const, endedAt: now } : x));
        if (steps.some((x) => x.id === ev.id)) return { ...l, steps };
        return { ...l, steps: [...steps, { id: ev.id, kind: 'tool', name: ev.name, args: shortArgs(rec(ev.args)), status: 'running', startedAt: now, seq: -1 }] };
      });
    case 'toolResult': {
      const summary = ev.content.length > 160 ? `${ev.content.slice(0, 160)}...` : ev.content;
      let out = s;
      for (const laneId of s.laneOrder) {
        out = withLane(out, laneId, (l) => ({
          ...l,
          steps: l.steps.map((x) => (x.id === ev.id || x.id === `ap-${ev.id}`) && x.status !== 'done' && x.status !== 'error'
            ? { ...x, status: ev.isError ? 'error' as const : 'done' as const, endedAt: now, ...(summary ? { summary } : {}) } : x),
        }));
      }
      // A finished write tool means its approval has been used; a failed one was denied or refused.
      out = { ...out, approvals: out.approvals.map((x) => (x.id === ev.id && x.state === 'pending' ? { ...x, state: ev.isError ? 'denied' as const : 'allowed' as const } : x)) };
      return afterApprovalChange(out);
    }
    case 'text':
      if (!ev.delta) return s;
      return withLane(s, thread, (l) => {
        const last = l.steps[l.steps.length - 1];
        if (last && last.kind === 'message' && last.status === 'running') {
          return { ...l, steps: [...l.steps.slice(0, -1), { ...last, text: (last.text ?? '') + ev.delta }] };
        }
        return { ...l, steps: [...l.steps, { id: `msg-${thread}-${now}-${l.steps.length}`, kind: 'message', name: 'Agent note', status: 'running', startedAt: now, text: ev.delta, seq: -1 }] };
      });
    case 'subagent':
      if (ev.phase === 'start') return ensureLane(s, thread, now, ev.title, 'main');
      return withLane(s, thread, (l) => ({ ...endSteps(l, now), status: 'done' }));
    default: return s; // compaction
  }
}
