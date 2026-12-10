import type { ResultPayload, SessionEvent, StartedRun } from './types';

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
}

export interface Lane {
  id: string;
  name: string;
  parent?: string;
  status: 'running' | 'done';
  startedAt: number;
  steps: Step[];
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
  result: ResultPayload | null;
  error?: string;
}

export const initialRun: RunState = {
  status: 'idle', lanes: {}, laneOrder: [], approvals: [], cost: 0, tokens: 0, result: null,
};

export type Action =
  | { t: 'reset' }
  | { t: 'starting'; caseDir: string }
  | { t: 'started'; run: StartedRun; now: number }
  | { t: 'event'; ev: SessionEvent; now: number }
  | { t: 'result'; r: ResultPayload | null }
  | { t: 'error'; msg: string }
  | { t: 'approval'; id: string; state: ApprovalCall['state']; reason?: string; error?: string; now?: number };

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
  const lane: Lane = { id, name: name ?? (id === 'main' ? 'Paylock agent' : id), status: 'running', startedAt: now, steps: [], ...(parent ? { parent } : {}) };
  return { ...s, lanes: { ...s.lanes, [id]: lane }, laneOrder: [...s.laneOrder, id] };
}

function withLane(s: RunState, id: string, fn: (l: Lane) => Lane): RunState {
  const l = s.lanes[id];
  return l ? { ...s, lanes: { ...s.lanes, [id]: fn(l) } } : s;
}

function metrics(s: RunState, ev: SessionEvent): RunState {
  const m = rec(ev['metrics']);
  const cost = num(m['total_cost_in_usd']);
  const tokens = num(m['total_tokens']) ?? ((num(m['input_tokens']) ?? 0) + (num(m['output_tokens']) ?? 0) || undefined);
  return { ...s, cost: cost ?? s.cost, tokens: tokens ?? s.tokens };
}

const TOOL_START = /^tool[._](call[._])?(created|started|requested)$/;
const TOOL_END = /^tool[._](call[._])?(done|completed|result|finished|failed|error)$/;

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
    case 'approval': {
      const approvals = s.approvals.map((x) => x.id === a.id
        ? { ...x, state: a.state, ...(a.reason !== undefined ? { reason: a.reason } : {}), error: a.error, ...(a.now ? { decidedAt: a.now } : {}) }
        : x);
      return afterApprovalChange({ ...s, approvals });
    }
    case 'event': return applyEvent(s, a.ev, a.now);
  }
}

function applyEvent(s0: RunState, ev: SessionEvent, now: number): RunState {
  const thread = str(ev['thread_id']) ?? 'main';
  let s = ensureLane(s0, thread, now);
  const type = ev.type;

  if (type === 'tool.approval_required') {
    const calls = Array.isArray(ev['tool_calls']) ? (ev['tool_calls'] as unknown[]) : [];
    const added = calls.map((c): ApprovalCall => {
      const o = rec(c);
      return {
        id: str(o['id']) ?? str(o['tool_call_id']) ?? `approval-${now}`,
        name: str(o['name']) ?? str(rec(o['function'])['name']) ?? 'tool',
        args: rec(o['arguments'] ?? o['args'] ?? rec(o['function'])['arguments']),
        threadId: thread,
        ...(str(ev['expires_at']) ? { expiresAt: str(ev['expires_at'])! } : {}),
        state: 'pending',
      };
    }).filter((c) => !s.approvals.some((x) => x.id === c.id));
    s = withLane(s, thread, (l) => ({
      ...l,
      steps: [...l.steps, ...added.map((c): Step => ({ id: `ap-${c.id}`, kind: 'approval', name: `Waiting for approval: ${c.name}`, status: 'waiting', startedAt: now }))],
    }));
    return afterApprovalChange({ ...s, approvals: [...s.approvals, ...added] });
  }
  if (TOOL_START.test(type)) {
    const name = str(ev['name']) ?? str(ev['tool_name']) ?? str(rec(ev['tool'])['name']) ?? 'tool';
    const args = rec(ev['arguments'] ?? ev['args'] ?? ev['input']);
    const id = str(ev['tool_call_id']) ?? str(ev['id']) ?? `${name}-${now}`;
    return withLane(s, thread, (l) => {
      const steps = l.steps.map((x) => (x.kind === 'message' && x.status === 'running' ? { ...x, status: 'done' as const, endedAt: now } : x));
      if (steps.some((x) => x.id === id)) return { ...l, steps };
      return { ...l, steps: [...steps, { id, kind: 'tool', name, args: shortArgs(args), status: 'running', startedAt: now }] };
    });
  }
  if (TOOL_END.test(type)) {
    const id = str(ev['tool_call_id']) ?? str(ev['id']);
    const failed = /failed|error/.test(type) || ev['is_error'] === true;
    const summary = str(ev['summary']) ?? str(ev['result_summary']) ?? str(ev['output']);
    const name = str(ev['name']) ?? str(ev['tool_name']);
    let out = s;
    for (const laneId of s.laneOrder) {
      out = withLane(out, laneId, (l) => ({
        ...l,
        steps: l.steps.map((x) => (x.id === id || x.id === `ap-${id}`) && x.status !== 'done' && x.status !== 'error'
          ? { ...x, status: failed ? 'error' as const : 'done' as const, endedAt: now, ...(summary ? { summary } : {}) } : x),
      }));
    }
    // A finished write tool means its approval has been used.
    out = { ...out, approvals: out.approvals.map((x) => (x.id === id && x.state === 'pending' ? { ...x, state: 'allowed' as const } : x)) };
    void name;
    return afterApprovalChange(out);
  }
  switch (type) {
    case 'turn.created': return s.status === 'done' ? s : { ...s, status: s.status === 'waiting' ? 'waiting' : 'running' };
    case 'model.message.delta': {
      const text = str(ev['delta']) ?? str(ev['text']) ?? str(ev['content']);
      if (!text) return s;
      return withLane(s, thread, (l) => {
        const last = l.steps[l.steps.length - 1];
        if (last && last.kind === 'message' && last.status === 'running') {
          return { ...l, steps: [...l.steps.slice(0, -1), { ...last, text: (last.text ?? '') + text }] };
        }
        return { ...l, steps: [...l.steps, { id: `msg-${now}-${l.steps.length}`, kind: 'message', name: 'Agent note', status: 'running', startedAt: now, text }] };
      });
    }
    case 'thread.created': {
      const name = str(ev['name']) ?? str(ev['title']) ?? str(ev['agent_name']);
      return ensureLane(s, thread, now, name, str(ev['parent_thread_id']) ?? 'main');
    }
    case 'thread.done': {
      return withLane(s, thread, (l) => ({ ...l, status: 'done', steps: l.steps.map((x) => (x.status === 'running' ? { ...x, status: 'done', endedAt: now } : x)) }));
    }
    case 'turn.update': return metrics(s, ev);
    case 'turn.done': {
      const m = metrics(s, ev);
      let out: RunState = { ...m, status: 'done', endedAt: now };
      for (const id of out.laneOrder) {
        out = withLane(out, id, (l) => ({ ...l, status: 'done', steps: l.steps.map((x) => (x.status === 'running' ? { ...x, status: 'done', endedAt: now } : x)) }));
      }
      return out;
    }
    case 'turn.failed': case 'error': case 'turn.error':
      return { ...s, status: 'error', endedAt: now, error: str(ev['message']) ?? str(ev['error']) ?? 'The run failed.' };
    default: return s;
  }
}
