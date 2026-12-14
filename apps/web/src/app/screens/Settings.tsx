import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { errText } from '../../lib/errors';
import { CURRENCIES, majorUnits, money, parseMajor } from '../../lib/format';
import { PACK_LABEL, RAIL_OPTIONS, railLabel } from '../../lib/labels';
import { changed, useLoad } from '../../lib/load';
import type { Ccy, Settings as S } from '../../lib/types';
import { Head, LoadError, SettingsTabs, Skeleton } from '../ui';
import { cronText } from './Connect';

type Limits = Record<Ccy, string>;
const toText = (r: Record<Ccy, number>): Limits => Object.fromEntries(CURRENCIES.map((c) => [c, majorUnits(r[c] ?? 0, c)])) as Limits;
const PACKS = ['IN'];
const COUNTRIES: [string, string][] = [['GB', 'United Kingdom'], ['IN', 'India'], ['US', 'United States'], ['DE', 'Germany'], ['FR', 'France'], ['NL', 'Netherlands'], ['ES', 'Spain']];

export function Settings() {
  const loaded = useLoad(() => api.getSettings(), []);
  const models = useLoad(() => api.listModels().catch(() => null), []);
  const [d, setD] = useState<S | null>(null);
  const [dual, setDual] = useState<Limits | null>(null);
  const [nv, setNv] = useState<Limits | null>(null);
  const [emails, setEmails] = useState('');
  const [wd, setWd] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const s = loaded.data;
    if (!s || d) return;
    setD(s); setDual(toText(s.dualApprovalLimit)); setNv(toText(s.newVendorLimit));
    setEmails(s.notify.email.join(', ')); setWd(String(Math.round(s.watchdogSeconds / 60)));
  }, [loaded.data, d]);

  if (loaded.error && !loaded.data) return <><Head crumbs={[['Settings']]} title="Settings" /><LoadError error={loaded.error} retry={loaded.reload} /></>;
  if (!d || !dual || !nv) return <><Head crumbs={[['Settings']]} title="Settings" /><div className="pn"><Skeleton lines={10} /></div></>;

  const set = <K extends keyof S>(k: K, v: S[K]) => { setD({ ...d, [k]: v }); setMsg(null); };

  const save = async () => {
    const lim = (t: Limits, label: string): Record<Ccy, number> | string => {
      const out = {} as Record<Ccy, number>;
      for (const c of CURRENCIES) {
        const v = parseMajor(t[c]);
        if (v === null) return `${label} for ${c} must be a number, for example 25,000.`;
        out[c] = v;
      }
      return out;
    };
    const dl = lim(dual, 'The approval limit');
    const nl = lim(nv, 'The new-vendor limit');
    const mins = Number(wd);
    const list = emails.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);
    const bad = list.find((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
    const err = !d.workspaceName.trim() ? 'Give the workspace a name.' : typeof dl === 'string' ? dl : typeof nl === 'string' ? nl
      : !(Number.isInteger(mins) && mins >= 1 && mins <= 30) ? 'The watchdog must be between 1 and 30 minutes.'
      : bad ? `${bad} is not an email address.` : null;
    if (err || typeof dl === 'string' || typeof nl === 'string') { setMsg({ ok: false, text: err ?? '' }); return; }
    setSaving(true); setMsg(null);
    try {
      const patch: Partial<S> = {
        workspaceName: d.workspaceName.trim(), defaultModel: d.defaultModel, railsByCurrency: d.railsByCurrency, countryPacks: d.countryPacks, homeCountry: d.homeCountry,
        dualApprovalLimit: dl, newVendorLimit: nl, watchdogSeconds: mins * 60, notify: { email: list, slack: d.notify.slack, inApp: true },
      };
      const next = await api.putSettings(patch);
      setD(next); setDual(toText(next.dualApprovalLimit)); setNv(toText(next.newVendorLimit)); setEmails(next.notify.email.join(', '));
      setMsg({ ok: true, text: 'Saved. New runs use these settings.' });
      changed();
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
    setSaving(false);
  };

  const modelOpts = models.data?.models.map((m) => m.name) ?? [];
  if (!modelOpts.includes(d.defaultModel)) modelOpts.unshift(d.defaultModel);

  return (
    <>
      <Head crumbs={[['Settings']]} title="Settings" sub="Workspace defaults. A run can choose its own model." acts={<SettingsTabs value="workspace" />} />
      <form className="pn" id="setf" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="sgrid2"><div><h3>Workspace</h3><p className="d">The name shown in the sidebar and in emails.</p></div>
          <div><label className="fl" htmlFor="wsn">Workspace name</label>
            <input className="inp" id="wsn" style={{ width: 'min(420px,100%)' }} maxLength={80} value={d.workspaceName} onChange={(e) => set('workspaceName', e.target.value)} /></div></div>

        <div className="sgrid2"><div><h3>Model</h3><p className="d">Default for new runs. Code checks run the same with any model.</p></div>
          <div><label className="fl" htmlFor="smd">Default model</label>
            <select className="sel" id="smd" style={{ width: 'min(320px,100%)' }} value={d.defaultModel} onChange={(e) => set('defaultModel', e.target.value)}>
              {modelOpts.map((m) => <option key={m} value={m}>{m}</option>)}
            </select></div></div>

        <div className="sgrid2"><div><h3>Payout rails</h3><p className="d">One rail per currency. Sandbox only.</p></div>
          <div>{CURRENCIES.map((c) => {
            const opts = [...new Set([...(RAIL_OPTIONS[c] ?? []), d.railsByCurrency[c]])];
            return (
              <div className="rowf" key={c}>
                <label className="num" htmlFor={`rl${c}`}>{c}</label>
                <select className="sel" id={`rl${c}`} value={d.railsByCurrency[c]} onChange={(e) => set('railsByCurrency', { ...d.railsByCurrency, [c]: e.target.value })}>
                  {opts.map((o) => <option key={o} value={o}>{railLabel(o)}</option>)}
                </select>
                <span className="dim sm1">{c === 'INR' ? 'NEFT, RTGS, IMPS' : c === 'USD' ? 'ACH or wire' : 'SWIFT and local'}</span>
              </div>
            );
          })}</div></div>

        <div className="sgrid2"><div><h3>Country</h3><p className="d">Home country and local rules on top of the universal checks.</p></div>
          <div>
            <label className="fl" htmlFor="hc">Home country</label>
            <select className="sel" id="hc" style={{ width: 'min(320px,100%)' }} value={d.homeCountry} onChange={(e) => set('homeCountry', e.target.value)}>
              {[...COUNTRIES, ...(COUNTRIES.some(([k]) => k === d.homeCountry) ? [] : [[d.homeCountry, d.homeCountry] as [string, string]])].map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <div style={{ marginTop: 10 }}>
              <label className="chk"><input type="checkbox" checked disabled /> Universal checks, always on</label>
              {PACKS.map((p) => (
                <label className="chk" key={p}><input type="checkbox" checked={d.countryPacks.includes(p)} onChange={(e) => set('countryPacks', e.target.checked ? [...d.countryPacks, p] : d.countryPacks.filter((x) => x !== p))} /> {PACK_LABEL[p] ?? p}</label>
              ))}
              <p className="hint">More country packs are not available yet.</p>
            </div>
          </div></div>

        <div className="sgrid2"><div><h3>Approval limits</h3><p className="d">Above this payable amount per currency, a second person must sign.</p></div>
          <div>{CURRENCIES.map((c) => (
            <div className="rowf" key={c}><label className="num" htmlFor={`lm${c}`}>{c}</label><input className="inp num" id={`lm${c}`} inputMode="decimal" value={dual[c]} onChange={(e) => { setDual({ ...dual, [c]: e.target.value }); setMsg(null); }} /><span className="dim sm1">{parseMajor(dual[c]) !== null ? money(parseMajor(dual[c])!, c) : 'Not a number'}</span></div>
          ))}</div></div>

        <div className="sgrid2"><div><h3>New vendors</h3><p className="d">A first payment at or above this amount to a vendor created in the last 30 days is held.</p></div>
          <div>{CURRENCIES.map((c) => (
            <div className="rowf" key={c}><label className="num" htmlFor={`nv${c}`}>{c}</label><input className="inp num" id={`nv${c}`} inputMode="decimal" value={nv[c]} onChange={(e) => { setNv({ ...nv, [c]: e.target.value }); setMsg(null); }} /><span className="dim sm1">{parseMajor(nv[c]) !== null ? money(parseMajor(nv[c])!, c) : 'Not a number'}</span></div>
          ))}</div></div>

        <div className="sgrid2"><div><h3>Watchdog</h3><p className="d">If the agent stalls, the board is finalised from code. It never releases on its own.</p></div>
          <div><label className="fl" htmlFor="wd">Minutes</label><input className="inp num" id="wd" type="number" min={1} max={30} value={wd} style={{ width: 100 }} onChange={(e) => { setWd(e.target.value); setMsg(null); }} /></div></div>

        <div className="sgrid2"><div><h3>Notifications</h3><p className="d">Who hears when a run is ready to sign, a vendor is flagged or a payout fails.</p></div>
          <div>
            <label className="fl" htmlFor="em">Email</label>
            <input className="inp" id="em" style={{ width: 'min(420px,100%)' }} value={emails} placeholder="controller@company.com" onChange={(e) => { setEmails(e.target.value); setMsg(null); }} />
            <p className="hint">Separate addresses with commas.</p>
            <label className="chk" style={{ marginTop: 8 }}><input type="checkbox" checked={d.notify.slack} onChange={(e) => set('notify', { ...d.notify, slack: e.target.checked })} /> Slack, when a webhook is set on the server</label>
            <label className="chk"><input type="checkbox" checked disabled /> In the app, always on</label>
          </div></div>

        {d.schedule && (
          <div className="sgrid2"><div><h3>Payment day</h3><p className="d">When a scheduled run starts by itself.</p></div>
            <div><dl className="kv2" style={{ maxWidth: 420 }}><dt>Schedule</dt><dd>{cronText(d.schedule.cron)}</dd><dt>Source</dt><dd>{d.schedule.source}</dd></dl></div></div>
        )}

        <div className="savebar">
          <button className="b pri" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
          {msg && <span className={msg.ok ? 'hint' : 'err'} style={{ margin: 0 }} role={msg.ok ? 'status' : 'alert'}>{msg.text}</span>}
        </div>
      </form>
    </>
  );
}
