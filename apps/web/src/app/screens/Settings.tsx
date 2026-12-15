import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { errText } from '../../lib/errors';
import { CURRENCIES, majorUnits, money, parseMajor } from '../../lib/format';
import { PACK_LABEL, RAIL_OPTIONS, railLabel } from '../../lib/labels';
import { changed, useLoad } from '../../lib/load';
import type { Ccy, Settings as S } from '../../lib/types';
import { Badge, Banner, Button, Checkbox, Field, Input, Select, Skeleton, toast } from '../../components';
import { Head, SettingsTabs } from '../ui';
import { useMe } from '../approval';
import { cronText } from './Connect';

type Limits = Record<Ccy, string>;
interface Form {
  name: string; model: string; rails: Record<string, string>; home: string; packs: string[];
  dual: Limits; nv: Limits; wd: string; emails: string; slack: boolean;
}
type Errors = Partial<Record<'name' | 'wd' | 'emails' | `dual${Ccy}` | `nv${Ccy}`, string>>;

const toText = (r: Record<Ccy, number>): Limits => Object.fromEntries(CURRENCIES.map((c) => [c, majorUnits(r[c] ?? 0, c)])) as Limits;
const toForm = (s: S): Form => ({
  name: s.workspaceName, model: s.defaultModel, rails: { ...s.railsByCurrency }, home: s.homeCountry, packs: [...s.countryPacks],
  dual: toText(s.dualApprovalLimit), nv: toText(s.newVendorLimit), wd: String(Math.round(s.watchdogSeconds / 60)),
  emails: s.notify.email.join(', '), slack: s.notify.slack,
});
const PACKS = ['IN'];
const COUNTRIES: [string, string][] = [['GB', 'United Kingdom'], ['IN', 'India'], ['US', 'United States'], ['DE', 'Germany'], ['FR', 'France'], ['NL', 'Netherlands'], ['ES', 'Spain']];
const splitEmails = (t: string) => t.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);

function validate(f: Form): Errors {
  const e: Errors = {};
  if (!f.name.trim()) e.name = 'Give the workspace a name.';
  for (const c of CURRENCIES) {
    if (parseMajor(f.dual[c]) === null) e[`dual${c}`] = 'Enter a number, for example 25,000.';
    if (parseMajor(f.nv[c]) === null) e[`nv${c}`] = 'Enter a number, for example 25,000.';
  }
  const mins = Number(f.wd);
  if (!(f.wd.trim() && Number.isInteger(mins) && mins >= 1 && mins <= 30)) e.wd = 'Enter whole minutes from 1 to 30.';
  const bad = splitEmails(f.emails).find((m) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m));
  if (bad) e.emails = `${bad} is not an email address.`;
  return e;
}

const limitHint = (t: string, c: Ccy) => (parseMajor(t) !== null ? money(parseMajor(t)!, c) : undefined);

export function Settings() {
  const me = useMe();
  const loaded = useLoad(() => api.getSettings(), []);
  const models = useLoad(() => api.listModels().catch(() => null), []);
  const [d, setD] = useState<S | null>(null);
  const [base, setBase] = useState<Form | null>(null);
  const [f, setF] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const ro = me.data?.role === 'clerk';

  useEffect(() => {
    const s = loaded.data;
    if (!s || d) return;
    setD(s); setBase(toForm(s)); setF(toForm(s));
  }, [loaded.data, d]);

  const dirty = useMemo(() => !!f && !!base && JSON.stringify(f) !== JSON.stringify(base), [f, base]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  if (loaded.error && !loaded.data) return <><Head crumbs={[['Settings']]} title="Settings" /><Banner tone="error" title="Could not load settings." onRetry={loaded.reload}>{loaded.error}</Banner></>;
  if (!d || !f || !base) return <><Head crumbs={[['Settings']]} title="Settings" /><div className="pn"><Skeleton lines={10} /></div></>;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF({ ...f, [k]: v }); setSaveError(null); setErrors((x) => { const { [k as keyof Errors]: _, ...rest } = x; return rest; }); };
  const setLimit = (k: 'dual' | 'nv', c: Ccy, v: string) => {
    setF({ ...f, [k]: { ...f[k], [c]: v } }); setSaveError(null);
    setErrors((x) => { const { [`${k}${c}` as keyof Errors]: _, ...rest } = x; return rest; });
  };
  const discard = () => { setF(base); setErrors({}); setSaveError(null); };

  const save = async () => {
    const errs = validate(f);
    setErrors(errs);
    if (Object.keys(errs).length) { setSaveError('Fix the highlighted fields to save.'); return; }
    const lim = (t: Limits) => Object.fromEntries(CURRENCIES.map((c) => [c, parseMajor(t[c])!])) as Record<Ccy, number>;
    setSaving(true); setSaveError(null);
    try {
      const patch: Partial<S> = {
        workspaceName: f.name.trim(), defaultModel: f.model, railsByCurrency: f.rails, countryPacks: f.packs, homeCountry: f.home,
        dualApprovalLimit: lim(f.dual), newVendorLimit: lim(f.nv), watchdogSeconds: Number(f.wd) * 60, notify: { email: splitEmails(f.emails), slack: f.slack, inApp: true },
      };
      const next = await api.putSettings(patch);
      const nf = toForm(next);
      setD(next); setBase(nf); setF(nf);
      toast.success('Settings saved. New runs use them.');
      changed();
    } catch (e) { setSaveError(errText(e).replace(/^\d+ [^:]*: /, '').replace(/^\{"error":"(.*)"\}$/, '$1')); }
    setSaving(false);
  };

  const modelOpts = models.data?.models.map((m) => m.name) ?? [];
  if (!modelOpts.includes(f.model)) modelOpts.unshift(f.model);
  const countries = [...COUNTRIES, ...(COUNTRIES.some(([k]) => k === f.home) ? [] : [[f.home, f.home] as [string, string]])];

  return (
    <>
      <Head crumbs={[['Settings']]} title="Settings" sub="Workspace defaults. A run can choose its own model." acts={<SettingsTabs value="workspace" />} />
      {ro && <Banner tone="info" title="View only." className="mb">Only the owner and approvers can change these settings.</Banner>}
      <form className="pn" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset className="fs" disabled={ro}>
          <div className="sgrid2"><div><h3>Workspace</h3><p className="d">The name shown in the sidebar and in emails.</p></div>
            <Field label="Workspace name" error={errors.name} className="fw-lg"><Input maxLength={80} value={f.name} onChange={(e) => set('name', e.target.value)} /></Field></div>

          <div className="sgrid2"><div><h3>Model</h3><p className="d">Default for new runs. Code checks run the same with any model.</p></div>
            <Field label="Default model" className="fw-md"><Select block value={f.model} onChange={(v) => set('model', v)} options={modelOpts.map((m) => ({ value: m, label: m }))} /></Field></div>

          <div className="sgrid2"><div><h3>Payout rails</h3><p className="d">One rail per currency. Sandbox only.</p></div>
            <div className="fgrid">{CURRENCIES.map((c) => {
              const opts = [...new Set([...(RAIL_OPTIONS[c] ?? []), f.rails[c]!])];
              return (
                <Field key={c} label={c} hint={c === 'INR' ? 'NEFT, RTGS, IMPS' : c === 'USD' ? 'ACH or wire' : 'SWIFT and local'}>
                  <Select block value={f.rails[c]} onChange={(v) => set('rails', { ...f.rails, [c]: v })} options={opts.map((o) => ({ value: o, label: railLabel(o) }))} />
                </Field>
              );
            })}</div></div>

          <div className="sgrid2"><div><h3>Country</h3><p className="d">Home country and local rules on top of the universal checks.</p></div>
            <div>
              <Field label="Home country" className="fw-md"><Select block value={f.home} onChange={(v) => set('home', v)} options={countries.map(([value, label]) => ({ value, label }))} /></Field>
              <div className="chks">
                <div className="chk"><Badge tone="muted">Always on</Badge> Universal checks</div>
                {PACKS.map((p) => (
                  <Checkbox key={p} checked={f.packs.includes(p)} onChange={(e) => set('packs', e.target.checked ? [...f.packs, p] : f.packs.filter((x) => x !== p))}>{PACK_LABEL[p] ?? p}</Checkbox>
                ))}
                <p className="hint">More country packs are not available yet.</p>
              </div>
            </div></div>

          <div className="sgrid2"><div><h3>Approval limits</h3><p className="d">Above this payable amount per currency, a second person must sign. 0 means no limit.</p></div>
            <div className="fgrid">{CURRENCIES.map((c) => (
              <Field key={c} label={c} error={errors[`dual${c}`]} hint={limitHint(f.dual[c], c)}><Input className="num" inputMode="decimal" value={f.dual[c]} onChange={(e) => setLimit('dual', c, e.target.value)} /></Field>
            ))}</div></div>

          <div className="sgrid2"><div><h3>New vendors</h3><p className="d">A first payment at or above this amount to a vendor created in the last 30 days is held.</p></div>
            <div className="fgrid">{CURRENCIES.map((c) => (
              <Field key={c} label={c} error={errors[`nv${c}`]} hint={limitHint(f.nv[c], c)}><Input className="num" inputMode="decimal" value={f.nv[c]} onChange={(e) => setLimit('nv', c, e.target.value)} /></Field>
            ))}</div></div>

          <div className="sgrid2"><div><h3>Watchdog</h3><p className="d">If the agent stalls, the board is finalised from code. It never releases on its own.</p></div>
            <Field label="Minutes" error={errors.wd} className="fw-sm"><Input className="num" inputMode="numeric" value={f.wd} onChange={(e) => set('wd', e.target.value)} /></Field></div>

          <div className="sgrid2"><div><h3>Notifications</h3><p className="d">Who hears when a run is ready to sign, a vendor is flagged or a payout fails.</p></div>
            <div>
              <Field label="Email" error={errors.emails} hint="Separate addresses with commas." className="fw-lg"><Input value={f.emails} placeholder="controller@company.com" onChange={(e) => set('emails', e.target.value)} /></Field>
              <div className="chks">
                <Checkbox checked={f.slack} onChange={(e) => set('slack', e.target.checked)}>Slack, when a webhook is set on the server</Checkbox>
                <div className="chk"><Badge tone="muted">Always on</Badge> In the app</div>
              </div>
            </div></div>

          {d.schedule && (
            <div className="sgrid2"><div><h3>Payment day</h3><p className="d">When a scheduled run starts by itself.</p></div>
              <div><dl className="kv2 fw-lg"><dt>Schedule</dt><dd>{cronText(d.schedule.cron)}</dd><dt>Source</dt><dd>{d.schedule.source}</dd></dl></div></div>
          )}
        </fieldset>

        {dirty && !ro && (
          <div className="savebar is-sticky" role="region" aria-label="Unsaved changes">
            <b>Unsaved changes</b>
            {saveError && <span className="err" role="alert">{saveError}</span>}
            <span className="grow" />
            <Button type="button" onClick={discard} disabled={saving}>Discard</Button>
            <Button type="submit" variant="primary" loading={saving}>Save changes</Button>
          </div>
        )}
      </form>
    </>
  );
}
