import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { bytes } from '../lib/format';
import { useRun } from '../lib/store';
import type { CaseEntry, InventoryFile } from '../lib/types';
import { Empty, Page } from './ui';

const KIND_LABEL: Record<InventoryFile['kind'], string> = {
  payments: 'Payment run', vendors: 'Vendor master', ledger: 'Ledger', policy: 'Policy', inbox: 'Emails', invoice: 'Invoices', statement: 'Statements', other: 'Other',
};

export function NewRun({ go }: { go: (s: string) => void }) {
  const { run, start } = useRun();
  const [cases, setCases] = useState<CaseEntry[]>([]);
  const [path, setPath] = useState('');
  const [files, setFiles] = useState<InventoryFile[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { api.listCases().then(setCases).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e))); }, []);

  async function load(dir: string) {
    if (!dir.trim()) return;
    setLoading(true); setErr(null); setFiles(null);
    try { setFiles(await api.inspectCase(dir.trim())); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setLoading(false);
  }

  const groups = new Map<InventoryFile['kind'], InventoryFile[]>();
  for (const f of files ?? []) groups.set(f.kind, [...(groups.get(f.kind) ?? []), f]);
  const busy = run.status === 'starting' || run.status === 'running' || run.status === 'waiting';

  return (
    <Page title="New run" lead="Choose a week's payment folder. Paylock checks every payment and holds anything wrong. Nothing is paid until you approve.">
      <div className="card">
        <label className="field">
          <span>Sample or case</span>
          <select value={cases.some((c) => c.path === path) ? path : ''} onChange={(e) => { setPath(e.target.value); void load(e.target.value); }}>
            <option value="">Choose a folder...</option>
            {cases.map((c) => <option key={c.id} value={c.path}>{c.id} ({c.kind})</option>)}
          </select>
        </label>
        <label className="field">
          <span>Or type a folder path</span>
          <div className="row">
            <input value={path} placeholder="C:\payments\week-50" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void load(path); }} />
            <button className="btn" onClick={() => void load(path)} disabled={!path.trim() || loading}>{loading ? 'Reading...' : 'Read folder'}</button>
          </div>
        </label>
        {err && <p className="error">{err}</p>}
      </div>

      {files ? (
        <div className="card">
          <h2>Files found ({files.length})</h2>
          <div className="inventory">
            {[...groups.entries()].map(([kind, list]) => (
              <div key={kind} className="inv-group">
                <h3>{KIND_LABEL[kind]} <span className="muted">{list.length}</span></h3>
                <ul>
                  {list.map((f) => (
                    <li key={f.path}><span className="mono">{f.path}</span><span className="muted num">{f.rows !== undefined ? `${f.rows} rows` : bytes(f.size)}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="row end">
            <button className="btn btn-primary btn-large" disabled={busy} onClick={() => { void start(path.trim()); go('live'); }}>Start run</button>
          </div>
          {busy && <p className="muted">A run is already in progress. Starting again replaces it.</p>}
        </div>
      ) : (
        <Empty>Pick a folder to see its files before you start.</Empty>
      )}
    </Page>
  );
}
