/** Dev-only gallery of every component and state, at /app/_ui. Not bundled in production (see App.tsx). */
import { useMemo, useState, type ReactNode } from 'react';
import type { DecisionKind, RunStatus } from '../lib/types';
import {
  Badge, Banner, Button, Checkbox, Combobox, ConfirmDialog, DateField, DataTable, Dialog, Drawer, EmptyState, Field, IconButton, Input, Menu,
  Pagination, RadioGroup, Select, Skeleton, Spinner, StatusPill, Switch, Tabs, Textarea, Tooltip, toast, useConfirm, usePaginatedQuery, useUrlState,
  type Column, type SelectItems, type SelectOption,
} from './index';
import { IconClose, IconMore, IconRight } from './icons';
import './gallery.css';

const Sec = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="pn ui-gal-sec"><div className="tagbar"><span>{title}</span></div><div className="ui-gal-b">{children}</div></div>
);
const Row = ({ label, children }: { label?: string; children: ReactNode }) => (
  <div className={label ? 'ui-gal-row' : 'ui-gal-row is-nolabel'}>{label && <span className="ui-gal-k">{label}</span>}<div className="ui-gal-items">{children}</div></div>
);

const CCY: SelectItems = [
  { value: 'GBP', label: 'Pound sterling', hint: 'GBP' },
  { label: 'Euro area', options: [{ value: 'EUR', label: 'Euro' }, { value: 'CHF', label: 'Swiss franc', disabled: true }] },
  { label: 'Americas', options: [{ value: 'USD', label: 'US dollar' }, { value: 'CAD', label: 'Canadian dollar' }] },
  { value: 'INR', label: 'Indian rupee' },
];
const VENDORS: SelectOption[] = ['Acme Steel', 'Bluefin Logistics', 'Cobalt Print', 'Delta Office Supply', 'Evergreen Facilities', 'Fjord Freight', 'Granite Legal', 'Harbour Catering']
  .map((label, i) => ({ value: `v${i}`, label, disabled: i === 6 }));

interface Pay { id: string; vendor: string; ref: string; amount: number; decision: DecisionKind; note: string }
const DEC: DecisionKind[] = ['RELEASE', 'ADJUST', 'HOLD'];
const make = (n: number): Pay[] => Array.from({ length: n }, (_, i) => ({
  id: `p${i + 1}`, vendor: VENDORS[i % VENDORS.length]!.label, ref: `INV-${String(4100 + i).padStart(5, '0')}`,
  amount: ((i * 7919) % 900000) + 1250, decision: DEC[(i * 5) % 7 % 3]!,
  note: i % 3 ? 'Bank details match the vendor master and the last three payments.' : 'Remittance email asks to change the bank account to a new IBAN two days before the run.',
}));
const money = (m: number) => `£${(m / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`;
const ALL = make(1234);
const cols: Column<Pay>[] = [
  { key: 'ref', header: 'Invoice', cell: (r) => <span className="num">{r.ref}</span>, sortValue: (r) => r.ref, width: 120 },
  { key: 'vendor', header: 'Vendor', cell: (r) => r.vendor, sortValue: (r) => r.vendor },
  { key: 'note', header: 'Why', cell: (r) => r.note, truncate: true },
  { key: 'decision', header: 'Decision', cell: (r) => <StatusPill status={r.decision} />, sortValue: (r) => r.decision, width: 110 },
  { key: 'amount', header: 'Amount', cell: (r) => <span className="num">{money(r.amount)}</span>, sortValue: (r) => r.amount, align: 'right', width: 130 },
];

async function fakePage(p: { limit: number; cursor?: string }, signal: AbortSignal) {
  await new Promise((r, j) => { const t = setTimeout(r, 350); signal.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')); }); });
  const start = p.cursor ? Number(p.cursor) : 0;
  const items = ALL.slice(start, start + p.limit);
  return { items, nextCursor: start + p.limit < ALL.length ? String(start + p.limit) : null, total: ALL.length };
}

export default function Gallery() {
  const confirm = useConfirm();
  const [dlg, setDlg] = useState<null | 'form' | 'lg'>(null);
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [cd, setCd] = useState(false);
  const [row, setRow] = useUrlState('row');
  const [ccy, setCcy] = useState<string | null>(null);
  const [ccy2, setCcy2] = useState<string | null>('EUR');
  const [vendor, setVendor] = useState<string | null>(null);
  const [vendor2, setVendor2] = useState<string | null>('v3');
  const [dFrom, setDFrom] = useState('2026-12-02');
  const [dTo, setDTo] = useState('');
  const [chk, setChk] = useState(true);
  const [sw, setSw] = useState(true);
  const [rad, setRad] = useState('weekly');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(50);
  const [page2, setPage2] = useState(14);
  const [sel, setSel] = useState<Set<string>>(new Set(['p2']));
  const q = usePaginatedQuery(fakePage, { pageSize: 10 });
  const small = useMemo(() => make(8), []);
  const loadVendors = async (query: string, signal: AbortSignal) => {
    await new Promise((r) => setTimeout(r, 400));
    if (signal.aborted) return [];
    return VENDORS.filter((v) => v.label.toLowerCase().includes(query.toLowerCase()));
  };
  const submit = async () => {
    setBusy(true); setFormErr(null);
    await new Promise((r) => setTimeout(r, 1200));
    setBusy(false);
    setFormErr('The server rejected the name: a run called "May supplier run" already exists.');
  };

  return (
    <main className="amain ui-gal">
      <div className="crumb"><span>Dev</span><span aria-hidden>/</span><span>Components</span></div>
      <div className="ph"><div><h1>Component gallery</h1><p>Every component in apps/web/src/components, in each state. Dev builds only.</p></div></div>

      <Sec title="Button">
        {(['primary', 'secondary', 'ghost', 'danger', 'cobalt'] as const).map((v) => (
          <Row key={v} label={v}>
            <Button variant={v} size="sm">Small</Button>
            <Button variant={v}>Medium</Button>
            <Button variant={v} size="lg">Large</Button>
            <Button variant={v} iconEnd={<IconRight />}>With icon</Button>
            <Button variant={v} loading>Saving</Button>
            <Button variant={v} disabled>Disabled</Button>
          </Row>
        ))}
        <Row label="icon button">
          <IconButton label="Close"><IconClose /></IconButton>
          <IconButton label="More" variant="secondary"><IconMore /></IconButton>
          <IconButton label="Next" variant="primary" size="sm"><IconRight /></IconButton>
          <IconButton label="Loading" variant="secondary" loading><IconMore /></IconButton>
          <IconButton label="Disabled" variant="secondary" disabled><IconClose /></IconButton>
        </Row>
      </Sec>

      <Sec title="Dialog, confirm, drawer">
        <Row label="dialog">
          <Button onClick={() => { setFormErr(null); setDlg('form'); }}>Form dialog</Button>
          <Button onClick={() => setDlg('lg')}>Large dialog</Button>
        </Row>
        <Row label="confirm">
          <Button onClick={async () => toast.info(`Answer: ${await confirm({ title: 'Send the remittance emails?', body: 'Twelve vendors get an email with their payment date.', confirmLabel: 'Send emails' })}`)}>Default confirm</Button>
          <Button variant="danger" onClick={async () => toast.info(`Answer: ${await confirm({ title: 'Reject this run?', body: 'Nothing is paid. The preparer is told why.', confirmLabel: 'Reject run', tone: 'danger' })}`)}>Danger confirm</Button>
          <Button variant="danger" onClick={() => void confirm({ title: 'Delete the workspace?', body: 'Runs, vendors and the audit trail are removed for everyone.', confirmLabel: 'Delete workspace', tone: 'danger', typeToConfirm: 'DELETE' })}>Type to confirm</Button>
          <Button onClick={() => void confirm({ title: 'Approve 41 payments?', confirmLabel: 'Approve', action: () => new Promise((_, j) => setTimeout(() => j(new Error('Approval needs a second signer.')), 900)) })}>Confirm with failing action</Button>
          <Button onClick={() => setCd(true)}>Bare ConfirmDialog</Button>
        </Row>
        <Row label="drawer">
          <Button onClick={() => setRow('6', { push: true })}>Open drawer (?row=6)</Button>
        </Row>
      </Sec>

      <Sec title="Toast">
        <Row>
          <Button onClick={() => toast.success('Run approved. Payments go out tomorrow at 09:00.')}>Success</Button>
          <Button onClick={() => toast.error('Could not reach Xero.', { action: { label: 'Retry', onClick: () => toast.info('Retrying') } })}>Error with action</Button>
          <Button onClick={() => toast.info('Copied the run link.')}>Info</Button>
          <Button onClick={() => void toast.promise(new Promise((r) => setTimeout(r, 1500)), { loading: 'Approving the run', success: 'Approved', error: 'Could not approve' })}>Promise (ok)</Button>
          <Button onClick={() => void toast.promise(new Promise((_, j) => setTimeout(() => j(new Error('Signer mismatch')), 1500)), { loading: 'Approving the run', success: 'Approved', error: (e) => `Could not approve: ${String(e)}` }).catch(() => undefined)}>Promise (fails)</Button>
          <Button variant="ghost" onClick={() => toast.dismiss()}>Dismiss all</Button>
        </Row>
      </Sec>

      <Sec title="Date field">
        <div className="ui-gal-grid">
          <Field label="From" hint="Type YYYY-MM-DD or open the calendar. Max is the To date."><DateField value={dFrom} max={dTo || undefined} onChange={setDFrom} /></Field>
          <Field label="To" hint="Min is the From date"><DateField value={dTo} min={dFrom || undefined} onChange={setDTo} /></Field>
          <Field label="Due date" error="Choose a due date." required><DateField value="" onChange={() => undefined} /></Field>
          <Field label="Due date (disabled)"><DateField value="2026-12-24" disabled onChange={() => undefined} /></Field>
        </div>
        <Row label="compact"><DateField size="sm" className="ui-gal-date-sm" aria-label="Compact date" value={dFrom} onChange={setDFrom} /></Row>
      </Sec>
      <Sec title="Select, combobox, menu">
        <div className="ui-gal-grid">
          <Field label="Currency" hint="Groups, a disabled option and typeahead"><Select options={CCY} value={ccy} onChange={setCcy} placeholder="Choose a currency" name="ccy" block /></Field>
          <Field label="Currency (chosen)"><Select options={CCY} value={ccy2} onChange={setCcy2} block /></Field>
          <Field label="Currency" error="Choose the currency on the invoice." required><Select options={CCY} value={null} onChange={() => undefined} placeholder="Choose a currency" block /></Field>
          <Field label="Currency (disabled)"><Select options={CCY} value="GBP" disabled block /></Field>
          <Field label="Vendor" hint="Static options, filtered locally"><Combobox options={VENDORS} value={vendor} onChange={(v) => setVendor(v)} placeholder="Search vendors" /></Field>
          <Field label="Vendor (async)" hint="Fetches after 200 ms, 400 ms latency"><Combobox loadOptions={loadVendors} value={vendor2} selectedLabel="Delta Office Supply" onChange={(v) => setVendor2(v)} /></Field>
        </div>
        <Row label="menu">
          <Menu label="Actions" items={[
            { label: 'Download CSV', onSelect: () => toast.info('CSV downloaded') },
            { label: 'Copy link', onSelect: () => toast.info('Link copied'), hint: 'Shares the run with the workspace' },
            { label: 'Re-run checks', onSelect: () => undefined, disabled: true },
            'separator',
            { label: 'Reject run', tone: 'danger', onSelect: () => toast.error('Rejected') },
          ]} />
          <Menu icon label="Row actions" align="end" items={[{ label: 'Open', onSelect: () => undefined }, { label: 'Hold', onSelect: () => undefined }]} />
          <Menu label="Small" size="sm" variant="primary" items={[{ label: 'One', onSelect: () => undefined }]} />
        </Row>
      </Sec>

      <Sec title="Fields">
        <div className="ui-gal-grid">
          <Field label="Run name" hint="Shown to approvers"><Input placeholder="May supplier run" /></Field>
          <Field label="Approver email" required error="Enter an email address, like ana@acme.co"><Input type="email" defaultValue="ana@" /></Field>
          <Field label="Disabled"><Input value="Locked by policy" disabled readOnly /></Field>
          <Field label="Note to approvers" hint="Plain text, 500 characters"><Textarea placeholder="Why this run is late" /></Field>
        </div>
        <Row label="checkbox">
          <Checkbox checked={chk} onChange={(e) => setChk(e.target.checked)}>Email me when a run is ready</Checkbox>
          <Checkbox>Unchecked</Checkbox>
          <Checkbox indeterminate>Some rows</Checkbox>
          <Checkbox hint="Applies to new runs only" defaultChecked>Strict mode</Checkbox>
          <Checkbox disabled>Disabled</Checkbox>
          <Checkbox disabled defaultChecked>Disabled on</Checkbox>
          <Checkbox invalid>Invalid</Checkbox>
        </Row>
        <Row label="switch">
          <Switch checked={sw} onChange={(e) => setSw(e.target.checked)}>Auto-hold new bank details</Switch>
          <Switch hint="One email per run">Email alerts</Switch>
          <Switch disabled>Disabled</Switch>
          <Switch disabled defaultChecked>Disabled on</Switch>
        </Row>
        <div className="ui-gal-grid">
          <RadioGroup label="Schedule" name="sch" value={rad} onChange={setRad} options={[
            { value: 'weekly', label: 'Weekly', hint: 'Every Monday at 08:00' },
            { value: 'fortnightly', label: 'Fortnightly' },
            { value: 'monthly', label: 'Monthly', disabled: true, hint: 'Needs an Owner' },
          ]} />
          <RadioGroup label="Currency" name="seg" layout="segmented" defaultValue="GBP" options={[{ value: 'GBP', label: 'GBP' }, { value: 'EUR', label: 'EUR' }, { value: 'USD', label: 'USD' }]} />
          <RadioGroup label="Signers" name="sig" layout="segmented" error="Pick how many people sign." options={[{ value: '1', label: 'One' }, { value: '2', label: 'Two' }]} />
        </div>
      </Sec>

      <Sec title="Tabs (synced to ?tab=)">
        <Tabs label="Run sections" urlParam="tab" tabs={[
          { id: 'decisions', label: 'Decisions', count: 41, panel: <p>Decisions panel.</p> },
          { id: 'session', label: 'Session', panel: <p>Session panel.</p> },
          { id: 'evidence', label: 'Evidence', count: 7, panel: <p>Evidence panel.</p> },
          { id: 'audit', label: 'Audit', disabled: true, panel: null },
        ]} />
      </Sec>

      <Sec title="Pagination">
        <Pagination page={page} pageSize={size} total={1234} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />
        <Pagination page={page2} pageSize={50} total={1234} onPageChange={setPage2} />
        <Pagination mode="cursor" page={3} pageSize={50} hasNext onPageChange={() => undefined} />
        <Pagination page={1} pageSize={50} total={0} onPageChange={() => undefined} />
      </Sec>

      <Sec title="DataTable">
        <DataTable caption="Payments" columns={cols} rows={small} rowKey={(r) => r.id} defaultSort={{ key: 'amount', dir: 'desc' }}
          selected={sel} onSelectedChange={setSel} onRowActivate={(r) => setRow(r.id.slice(1), { push: true })} />
        <div className="ui-gal-split">
          <DataTable caption="Loading" columns={cols} rows={[]} rowKey={(r) => r.id} loading skeletonRows={4} />
          <DataTable caption="Empty" columns={cols} rows={[]} rowKey={(r) => r.id}
            empty={<EmptyState compact title="No payments match." action={<Button size="sm">Clear filters</Button>}>Try another status or vendor.</EmptyState>} />
        </div>
        <span className="ui-gal-k">Cursor API via usePaginatedQuery (1,234 rows, 10 a page)</span>
        <DataTable caption="Paged payments" columns={cols} rows={q.items} rowKey={(r) => r.id} loading={q.loading} skeletonRows={10} />
        <Pagination {...q.pagination} pageSizes={[10, 25, 50]} />
        <span className="ui-gal-k">Windowed: 1,234 rows in a 360px scroller</span>
        <DataTable caption="All payments" columns={cols} rows={ALL} rowKey={(r) => r.id} maxHeight={360} onRowActivate={(r) => toast.info(r.ref)} />
      </Sec>

      <Sec title="Badge, status, banner, empty, skeleton, tooltip, spinner">
        <Row label="badge">{(['neutral', 'cobalt', 'solid', 'success', 'warn', 'danger', 'muted'] as const).map((t) => <Badge key={t} tone={t} dot={t !== 'neutral'}>{t}</Badge>)}</Row>
        <Row label="run">{(['running', 'awaiting_approval', 'approved', 'rejected', 'finalised_by_watchdog', 'failed'] as RunStatus[]).map((s) => <StatusPill key={s} status={s} />)}</Row>
        <Row label="decision">{DEC.map((d) => <StatusPill key={d} status={d} />)}</Row>
        <Banner tone="info" title="Xero sync runs hourly.">The last sync finished at 10:02.</Banner>
        <Banner tone="warn" title="Xero is disconnected." action={<Button size="sm">Reconnect</Button>} onDismiss={() => undefined}>New runs cannot read bills until you reconnect.</Banner>
        <Banner tone="error" title="Could not load runs." onRetry={() => toast.info('Retrying')}>The server did not answer in 10 seconds.</Banner>
        <Banner tone="success" title="Run approved.">Payments go out tomorrow at 09:00.</Banner>
        <div className="ui-gal-split">
          <EmptyState title="No runs yet" action={<Button variant="primary">Start a run</Button>}>Connect Xero or upload a payment file, and Paylock checks every payment before anything is paid.</EmptyState>
          <div className="ui-gal-b"><Skeleton lines={4} /><Skeleton variant="block" h="sm" /></div>
        </div>
        <Row label="tooltip">
          <Tooltip content="Needs a second signer"><Button>Hover or focus me</Button></Tooltip>
          <Tooltip content="Removes the hold" placement="bottom"><IconButton label="Clear hold" variant="secondary"><IconClose /></IconButton></Tooltip>
        </Row>
        <Row label="spinner"><Spinner size="sm" /><Spinner /><Spinner size="lg" /></Row>
      </Sec>

      <Dialog open={dlg === 'form'} onClose={() => setDlg(null)} title="Rename run" description="Approvers see this name in emails." size="sm"
        onSubmit={() => void submit()} busy={busy} error={formErr}
        footer={<><Button onClick={() => setDlg(null)} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save name</Button></>}>
        <Field label="Run name" required><Input name="name" defaultValue="May supplier run" data-autofocus /></Field>
        <Field label="Currency"><Select options={CCY} defaultValue="GBP" name="ccy" block /></Field>
      </Dialog>
      <Dialog open={dlg === 'lg'} onClose={() => setDlg(null)} title="Evidence" size="lg" footer={<Button variant="primary" onClick={() => setDlg(null)}>Done</Button>}>
        <DataTable caption="Evidence" columns={cols} rows={small.slice(0, 4)} rowKey={(r) => r.id} />
      </Dialog>
      <ConfirmDialog open={cd} title="Hold this payment?" body="It stays out of the run until someone releases it." confirmLabel="Hold payment"
        onConfirm={() => { setCd(false); toast.success('Held'); }} onCancel={() => setCd(false)} />
      <Drawer open={row !== null} onClose={() => setRow(null)} title={`Payment ${row ?? ''}`} width="md"
        footer={<><Button onClick={() => setRow(null)}>Close</Button><Button variant="primary">Release</Button></>}>
        <p>Deep-linked with ?row={row}. Reload the page and it stays open.</p>
        <Field label="Note"><Textarea /></Field>
        <Menu label="More" items={[{ label: 'Hold', onSelect: () => undefined }]} />
      </Drawer>
    </main>
  );
}
