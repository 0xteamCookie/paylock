import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { money } from '../lib/format';
import { useRun } from '../lib/store';
import type { CaseEntry, CaseInspection, ModelList } from '../lib/types';
import { Empty, Page } from './ui';

const COUNT_LABEL: Record<keyof CaseInspection['counts'], string> = {
  payments: 'Payments', vendors: 'Vendors', ledger: 'Ledger rows', inbox: 'Emails', documents: 'Invoices and statements',
};

export function NewRun({ go }: { go: (s: string) => void }) {
  const { run, start } = useRun();
  const [cases, setCases] = useState<CaseEntry[]>([]);
  const [path, setPath] = useState('');
  const [files, setFiles] = useState<CaseInspection | null>(null);
  const [models, setModels] = useState<ModelList | null>(null);
  const [model, setModel] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { api.listCases().then(setCases).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e))); }, []);
  useEffect(() => { api.listModels().then(setModels).catch(() => setModels(null)); }, []);

  async function load(dir: string) {
    if (!dir.trim()) return;
    setLoading(true); setErr(null); setFiles(null);
    try { setFiles(await api.inspectCase(dir.trim())); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setLoading(false);
  }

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
          <h2>Folder summary</h2>
          <div className="inventory">
            <div className="inv-group">
              <ul>
                {(Object.keys(COUNT_LABEL) as (keyof CaseInspection['counts'])[]).map((k) => (
                  <li key={k}><span>{COUNT_LABEL[k]}</span><span className="muted num">{files.counts[k]}</span></li>
                ))}
              </ul>
            </div>
            {files.inputProblems.length > 0 && (
              <div className="inv-group">
                <h3>Problems reading the files <span className="muted">{files.inputProblems.length}</span></h3>
                <ul>{files.inputProblems.map((p, i) => <li key={i}>{p.message}</li>)}</ul>
              </div>
            )}
            {files.mappingNotes.length > 0 && (
              <div className="inv-group">
                <h3>Columns Paylock matched <span className="muted">{files.mappingNotes.length}</span></h3>
                <ul>{files.mappingNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </div>
            )}
            <div className="inv-group">
              <h3>Payments {files.counts.payments > files.payments.length && <span className="muted">first {files.payments.length}</span>}</h3>
              <ul>
                {files.payments.map((p) => (
                  <li key={p.rowId}><span className="mono">{p.rowId} {p.vendorId} {p.invoiceRefs.join(', ')}</span><span className="muted num">{money(p.amount, p.currency)}</span></li>
                ))}
              </ul>
            </div>
            <div className="inv-group">
              <h3>Vendors {files.counts.vendors > files.vendors.length && <span className="muted">first {files.vendors.length}</span>}</h3>
              <ul>{files.vendors.map((v) => <li key={v.vendorId}><span>{v.name}</span><span className="muted mono">{v.vendorId}</span></li>)}</ul>
            </div>
            {files.documents.length > 0 && (
              <div className="inv-group">
                <h3>Documents <span className="muted">{files.documents.length}</span></h3>
                <ul>{files.documents.map((d) => <li key={d}><span className="mono">{d}</span></li>)}</ul>
              </div>
            )}
          </div>
          {models && (
            <label className="field">
              <span>Model</span>
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">Server default ({models.default})</option>
                {models.models.map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
              </select>
            </label>
          )}
          <div className="row end">
            <button className="btn btn-primary btn-large" disabled={busy} onClick={() => { void start(path.trim(), model || undefined); go('live'); }}>Start run</button>
          </div>
          {busy && <p className="muted">A run is already in progress. Starting again replaces it.</p>}
        </div>
      ) : (
        <Empty>Pick a folder to see its files before you start.</Empty>
      )}
    </Page>
  );
}
