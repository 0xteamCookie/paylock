import { useEffect, useState } from 'react';
import { clock, compact, usd } from '../lib/format';
import type { Lane, RunState, Step } from '../lib/run';
import { useRun } from '../lib/store';
import { Empty, Page } from './ui';

const STATUS_TEXT: Record<RunState['status'], string> = {
  idle: 'No run yet', starting: 'Starting', running: 'Running', waiting: 'Waiting for your approval', done: 'Finished', error: 'Failed',
};

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function StepRow({ s }: { s: Step }) {
  const dur = s.endedAt ? `${((s.endedAt - s.startedAt) / 1000).toFixed(1)}s` : '';
  return (
    <li className={`step step-${s.status} step-${s.kind}`}>
      <span className="dot" aria-hidden />
      <div className="step-body">
        {s.kind === 'message' ? (
          <p className="step-text">{s.text}</p>
        ) : (
          <>
            <div className="step-title"><b className={s.kind === 'approval' ? '' : 'mono'}>{s.name}</b>{s.args && <span className="mono muted step-args">{s.args}</span>}</div>
            {s.summary && <div className="step-summary">{s.summary}</div>}
          </>
        )}
      </div>
      <span className="muted num step-dur">{s.status === 'running' ? 'running' : s.status === 'waiting' ? 'waiting' : dur}</span>
    </li>
  );
}

function LaneCard({ lane, compactView }: { lane: Lane; compactView?: boolean }) {
  return (
    <div className={`lane lane-${lane.status}`}>
      <div className="lane-head"><b>{lane.name}</b><span className={`lane-state lane-state-${lane.status}`}>{lane.status === 'done' ? 'Done' : 'Working'}</span></div>
      <ul className={`steps${compactView ? ' steps-compact' : ''}`}>
        {lane.steps.map((s) => <StepRow key={s.id} s={s} />)}
        {lane.steps.length === 0 && <li className="muted">Starting...</li>}
      </ul>
    </div>
  );
}

export function LiveRun({ go }: { go: (s: string) => void }) {
  const { run } = useRun();
  const active = run.status === 'running' || run.status === 'waiting' || run.status === 'starting';
  const now = useNow(active);
  if (run.status === 'idle') return <Page title="Live run"><Empty>No run yet. Start one from New run.</Empty></Page>;

  const elapsed = (run.endedAt ?? now) - (run.startedAt ?? now);
  const main = run.lanes['main'];
  const subs = run.laneOrder.filter((id) => id !== 'main').map((id) => run.lanes[id]!).filter(Boolean);
  const pending = run.approvals.filter((a) => a.state === 'pending' || a.state === 'sending').length;
  const url = run.started?.sessionUrl;

  return (
    <Page
      title="Live run"
      lead={run.caseDir}
      actions={url ? <a className="btn btn-primary" href={url} target="_blank" rel="noreferrer">Open in TrueForge</a> : null}
    >
      <div className="meter">
        <div><span className="meter-label">Status</span><span className={`meter-value status-${run.status}`}>{STATUS_TEXT[run.status]}</span></div>
        <div><span className="meter-label">Time</span><span className="meter-value num">{clock(elapsed)}</span></div>
        <div><span className="meter-label">Model</span><span className="meter-value">{run.started?.model?.replace(/^tfgateway\//, '') ?? '-'}</span></div>
        <div><span className="meter-label">{run.status === 'done' ? 'Final cost' : 'Cost'}</span><span className="meter-value num">{usd(run.cost)}</span></div>
        <div><span className="meter-label">Tokens</span><span className="meter-value num">{compact(run.tokens)}</span>{run.inputTokens !== undefined && run.outputTokens !== undefined && <span className="meter-label">{compact(run.inputTokens)} in / {compact(run.outputTokens)} out</span>}</div>
        <div><span className="meter-label">Sub-agents</span><span className="meter-value num">{subs.filter((s) => s.status === 'running').length} of {subs.length} working</span></div>
      </div>

      {run.error && <p className="error">{run.error}</p>}
      {pending > 0 && (
        <div className="banner banner-amber">
          <span>{pending} payment {pending === 1 ? 'batch needs' : 'batches need'} your approval before anything is paid.</span>
          <button className="btn btn-primary" onClick={() => go('approvals')}>Review approvals</button>
        </div>
      )}
      {run.result && (
        <div className="banner">
          <span>{run.result.stage === 'provisional'
            ? `Provisional board (code checks only) for ${run.result.result.decisions.length} payments. The agent is still working.`
            : `Decisions are ready for ${run.result.result.decisions.length} payments.`}</span>
          <button className="btn" onClick={() => go('decisions')}>View decisions</button>
        </div>
      )}

      <div className="live-grid">
        <div>
          <h2>Main agent</h2>
          {main ? <LaneCard lane={main} /> : <Empty>Waiting for the first event...</Empty>}
        </div>
        <div>
          <h2>Vendor sub-agents <span className="muted">running side by side</span></h2>
          {subs.length === 0 ? <Empty>No sub-agents yet. The agent starts one for each suspicious vendor.</Empty> : (
            <div className="sub-grid">{subs.map((l) => <LaneCard key={l.id} lane={l} compactView />)}</div>
          )}
        </div>
      </div>

    </Page>
  );
}
