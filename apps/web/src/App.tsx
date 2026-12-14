import { useEffect, useState } from 'react';
import { MOCK } from './lib/api';
import { RunProvider, useRun } from './lib/store';
import { Approvals } from './screens/Approvals';
import { Bank } from './screens/Bank';
import { Decisions } from './screens/Decisions';
import { LiveRun } from './screens/LiveRun';
import { NewRun } from './screens/NewRun';

const NAV = [
  { id: 'new', label: 'New run' },
  { id: 'live', label: 'Live run' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'bank', label: 'Bank and outbox' },
] as const;

function useHashScreen(): [string, (s: string) => void] {
  const read = () => window.location.hash.replace(/^#\/?/, '') || 'new';
  const [s, setS] = useState(read);
  useEffect(() => {
    const h = () => setS(read());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return [s, (n) => { window.location.hash = `/${n}`; }];
}

function Shell() {
  const [screen, go] = useHashScreen();
  const { run } = useRun();
  const pending = run.approvals.filter((a) => a.state === 'pending' || a.state === 'sending').length;
  const holds = run.result?.result.decisions.filter((d) => d.decision === 'HOLD').length ?? 0;
  const badge: Record<string, number> = { approvals: pending, decisions: holds };

  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="brand">Paylock<small>AP Desk</small></div>
        {NAV.map((n) => (
          <button key={n.id} className={`nav-item${screen === n.id ? ' nav-on' : ''}`} onClick={() => go(n.id)} aria-current={screen === n.id ? 'page' : undefined}>
            {n.label}
            {(badge[n.id] ?? 0) > 0 && <span className={`badge${n.id === 'approvals' ? ' badge-amber' : ' badge-red'}`}>{badge[n.id]}</span>}
          </button>
        ))}
        <div className="nav-foot">
          {MOCK ? 'Mock mode: sample data, no backend' : 'Connected to local agent'}
          <div>Synthetic data, mock bank</div>
        </div>
      </nav>
      <main className="main">
        {screen === 'live' ? <LiveRun go={go} />
          : screen === 'decisions' ? <Decisions go={go} />
          : screen === 'approvals' ? <Approvals />
          : screen === 'bank' ? <Bank />
          : <NewRun go={go} />}
      </main>
    </div>
  );
}

export function App() {
  return <RunProvider><Shell /></RunProvider>;
}
