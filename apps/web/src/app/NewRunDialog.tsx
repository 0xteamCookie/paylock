/**
 * New run dialog. Mount <NewRunHost /> once on a screen, then call openNewRun() from anywhere.
 * If no host is mounted, openNewRun() goes to /app/new, whose host opens the dialog on arrival.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, Button, Combobox, Dialog, Field, Input, Select, Skeleton, toast } from '../components';
import type { SelectOption } from '../components';
import { api } from '../lib/api';
import { errText } from '../lib/errors';
import { useLoad } from '../lib/load';
import { navigate } from '../lib/router';
import { useSessions } from '../lib/sessions';
import type { CaseInspection } from '../lib/types';

const EVT = 'paylock:new-run';
let hosts = 0;
let pending = false;

export function openNewRun(): void {
  if (hosts > 0) window.dispatchEvent(new Event(EVT));
  else { pending = true; navigate('/app/new'); }
}

const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const DEFAULT = 'default';

export function NewRunHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    hosts++;
    const show = () => setOpen(true);
    window.addEventListener(EVT, show);
    if (pending) { pending = false; show(); }
    return () => { hosts--; window.removeEventListener(EVT, show); };
  }, []);
  return <NewRunDialog open={open} onClose={() => setOpen(false)} />;
}

export function NewRunDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { start } = useSessions();
  const models = useLoad(() => api.listModels(), []);
  const cases = useLoad(() => api.listCases(), []);
  const [dir, setDir] = useState<string | null>(null);
  const [files, setFiles] = useState<CaseInspection | null>(null);
  const [reading, setReading] = useState(false);
  const [readErr, setReadErr] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [model, setModel] = useState(DEFAULT);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (open) return;
    setDir(null); setFiles(null); setReadErr(null); setName(''); setModel(DEFAULT); setErr(null);
  }, [open]);

  const loadOptions = useCallback(async (q: string): Promise<SelectOption[]> => {
    const t = q.trim().toLowerCase();
    const list = (cases.data ?? []).filter((c) => !t || c.id.toLowerCase().includes(t) || c.path.toLowerCase().includes(t))
      .slice(0, 50).map((c) => ({ value: c.path, label: c.id, hint: c.path }));
    const typed = q.trim();
    if (typed && !list.some((o) => o.value === typed)) list.push({ value: typed, label: `Use folder "${typed}"`, hint: '' });
    return list;
  }, [cases.data]);

  const pick = async (v: string | null) => {
    setDir(v); setFiles(null); setReadErr(null);
    if (!v) return;
    const n = ++seq.current;
    setReading(true);
    try {
      const r = await api.inspectCase(v);
      if (n === seq.current) setFiles(r);
    } catch (e) { if (n === seq.current) setReadErr(errText(e)); }
    if (n === seq.current) setReading(false);
  };

  const modelOptions: SelectOption[] = [
    { value: DEFAULT, label: `Workspace default${models.data ? ` (${models.data.default})` : ''}` },
    ...(models.data?.models.map((m) => ({ value: m.name, label: m.name })) ?? []),
  ];

  const submit = async () => {
    if (!files) return;
    setBusy(true); setErr(null);
    try {
      const id = await start({ caseDir: files.dir, name: name.trim() || `Supplier run · ${today()}`, trigger: 'upload', ...(model !== DEFAULT ? { model } : {}) });
      toast.success('Run started.');
      onClose();
      if (id) navigate(`/app/runs/${id}`);
    } catch (e) {
      setErr(errText(e));
      toast.error(`Could not start the run. ${errText(e)}`);
    }
    setBusy(false);
  };

  const empty = files?.counts.payments === 0;

  return (
    <Dialog open={open} onClose={onClose} title="New run" size="md" busy={busy} error={err}
      description="Choose a folder with the payment run, vendor master and ledger (CSV or XLSX), plus emails and invoice PDFs."
      onSubmit={() => void submit()}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!files || empty || reading}>Start run</Button></>}>
      <Field label="Folder or source" hint="Pick a folder under uploads, samples or cases, or type a path." error={readErr ?? cases.error ?? undefined}>
        <Combobox value={dir} onChange={(v) => void pick(v)} loadOptions={loadOptions} selectedLabel={dir ?? undefined} placeholder="uploads/your-folder" />
      </Field>
      {reading && <Skeleton lines={3} label="Reading folder" />}
      {files && (
        <>
          <dl className="kv2 inv">
            <dt>Payments</dt><dd className="num">{files.counts.payments}</dd>
            <dt>Vendors</dt><dd className="num">{files.counts.vendors}</dd>
            <dt>Ledger lines</dt><dd className="num">{files.counts.ledger}</dd>
            <dt>Emails</dt><dd className="num">{files.counts.inbox}</dd>
            <dt>Invoices, statements</dt><dd className="num">{files.counts.documents}</dd>
          </dl>
          {empty && <Banner tone="warn" title="No payment run file in this folder." />}
          {files.inputProblems.length > 0 && <Banner tone="warn" title={`${files.inputProblems.length} problems reading the files.`}>{files.inputProblems.map((p) => p.message).join(' ')}</Banner>}
          {files.mappingNotes.length > 0 && <details><summary className="lnk sm1">How the files were read</summary><p className="hint">{files.mappingNotes.join(' ')}</p></details>}
        </>
      )}
      <Field label="Run name"><Input value={name} placeholder={`Supplier run · ${today()}`} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Model" hint="Code checks run the same with any model." error={models.error ?? undefined}>
        <Select value={model} onChange={setModel} options={modelOptions} />
      </Field>
    </Dialog>
  );
}
