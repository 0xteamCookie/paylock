import { useMemo } from 'react';
import type { ApprovalCall, RunState, Step } from '../lib/run';
import { compact, dur, usd } from '../lib/format';

interface Line { key: string; seq: number; sub: boolean; head?: string; step?: Step }

/** Every lane's steps as one list in arrival order, with a header row where a subagent starts. */
export function sessionLines(s: RunState, withNotes: boolean): Line[] {
  const approvalIds = new Set(s.approvals.map((a) => a.id));
  const out: Line[] = [];
  for (const id of s.laneOrder) {
    const lane = s.lanes[id];
    if (!lane) continue;
    const sub = id !== 'main';
    if (sub) out.push({ key: `h-${id}`, seq: lane.seq, sub, head: lane.name });
    for (const st of lane.steps) {
      if (st.kind === 'tool' && approvalIds.has(st.id)) continue;
      if (st.kind === 'message' && !withNotes) continue;
      out.push({ key: st.id, seq: st.seq, sub, step: st });
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

function badge(st: Step, approvals: Map<string, ApprovalCall>) {
  if (st.kind === 'approval') {
    const a = approvals.get(st.id);
    if (a?.state === 'allowed' || st.status === 'done') return <span className="bd ok">Approved</span>;
    if (a?.state === 'denied' || st.status === 'error') return <span className="bd h">Rejected</span>;
    return <span className="bd ap">Needs approval</span>;
  }
  if (st.kind === 'message') return null;
  if (st.status === 'running') return <span className="bd sb">Running</span>;
  if (st.status === 'error') return <span className="bd h">Error</span>;
  if (/^hold_/.test(st.name)) return <span className="bd h">Hold</span>;
  return <span className="bd ok">Done</span>;
}

export function SessionList({ s, notes = true, last, live }: { s: RunState; notes?: boolean; last?: number; live?: boolean }) {
  const allLines = useMemo(() => sessionLines(s, notes).map((l, i) => ({ ...l, no: i + 1 })), [s, notes]);
  const byStep = useMemo(() => new Map(s.approvals.map((a) => [`ap-${a.id}`, a])), [s.approvals]);
  const lines = last ? allLines.slice(-last) : allLines;
  if (lines.length === 0) {
    return <ol className="ses"><li><span className="tm">…</span><span className="tn" /><span className="dim">{s.status === 'error' ? 'The session could not be read.' : 'Waiting for the first event.'}</span><span /></li></ol>;
  }
  return (
    <ol className="ses" aria-live={live ? 'polite' : undefined}>
      {lines.map((l, i) => {
        if (l.head) return <li key={l.key} className="sa sah"><span className="tm">{String(l.no).padStart(2, '0')}</span><span className="tn">sub</span><span><b>subagent: {l.head}</b></span><span className="bd sb">Subagent</span></li>;
        const st = l.step!;
        const d = st.endedAt && st.endedAt - st.startedAt > 150 ? ` · ${((st.endedAt - st.startedAt) / 1000).toFixed(1)} s` : '';
        return (
          <li key={l.key} className={`${l.sub ? 'sa' : ''}${st.kind === 'message' ? ' msg' : ''}${live && i === lines.length - 1 ? ' new' : ''}`}>
            <span className="tm">{String(l.no).padStart(2, '0')}</span>
            <span className="tn">{l.sub ? 'sub' : 'main'}</span>
            {st.kind === 'message'
              ? <span className="o note">{st.text}</span>
              : <span><b>{st.name}</b>{(st.summary || st.args) && <span className="o">{st.summary ?? st.args}{d}</span>}</span>}
            {badge(st, byStep) ?? <span />}
          </li>
        );
      })}
    </ol>
  );
}

const STATUS: Record<RunState['status'], string> = {
  idle: 'Not started', starting: 'Connecting', running: 'Working', waiting: 'Waiting for approval', done: 'Finished', error: 'Failed',
};

export function SessionMeta({ s, model }: { s: RunState; model?: string }) {
  const tools = Object.values(s.lanes).reduce((n, l) => n + l.steps.filter((x) => x.kind === 'tool').length, 0);
  const subs = s.laneOrder.filter((id) => id !== 'main').length;
  const elapsed = s.startedAt && s.endedAt ? s.endedAt - s.startedAt : undefined;
  return (
    <dl className="kv2">
      <dt>Status</dt><dd>{s.noSession ? 'Finished' : STATUS[s.status]}</dd>
      <dt>Model</dt><dd>{(s.started?.model ?? model ?? '…').replace(/^tfgateway\//, '')}</dd>
      <dt>Tool calls</dt><dd className="num">{tools}</dd>
      <dt>Subagents</dt><dd className="num">{subs}</dd>
      <dt>Tokens in</dt><dd className="num">{s.inputTokens !== undefined ? compact(s.inputTokens) : '…'}</dd>
      <dt>Tokens out</dt><dd className="num">{s.outputTokens !== undefined ? compact(s.outputTokens) : '…'}</dd>
      <dt>Cost</dt><dd className="num">{s.status === 'done' ? usd(s.cost, 3) : '…'}</dd>
      {elapsed !== undefined && elapsed > 1000 && <><dt>Duration</dt><dd>{dur(elapsed)}</dd></>}
    </dl>
  );
}
