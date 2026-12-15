/** Dev-only press kit at /press: fixed-size artboards built from the landing's components, CSS and iso scenes. Screenshotted by `npm run press`. */
import { useEffect, useMemo, type ReactNode } from 'react';
import { globalRun } from '../landing/example';
import { Logo } from '../landing/Landing';
import { heroScene } from '../landing/iso';
import { Marked } from '../app/ui';
import { money, moneyList } from '../lib/format';
import { brandSvg, type BrandName } from './brands';
import { cubeIcon, FACES, flowScene } from './scenes';
import './press.css';

const rows = globalRun.rows;
const row = (id: number) => rows.find((r) => r.rowId === id)!;
const signed = rows.filter((r) => r.decision !== 'HOLD');

function Board({ name, w, h, children, className = '' }: { name: string; w: number; h: number; children: ReactNode; className?: string }) {
  return <section className={`ab ${className}`} data-press={name} style={{ width: w, height: h }}>{children}</section>;
}

function Head({ tag }: { tag: string }) {
  return <div className="ab-head"><span className="logo"><Logo />Paylock</span><span className="tag">{tag}</span></div>;
}

const Brand = ({ name, h = 20 }: { name: BrandName; h?: number }) => <span className="brand" dangerouslySetInnerHTML={{ __html: name === 'truefoundry' ? `<svg width="${h}" height="${h}" viewBox="0 0 ${h} ${h}">${brandSvg(name, h, 0, 0)}</svg>` : brandSvg(name, h) }} />;

const Hero = () => {
  const hero = useMemo(heroScene, []);
  return <svg className="iso" viewBox="110 30 960 620" role="img" aria-label="Supplier run · 19 Dec: 7 hold, 1 adjust, 7 release" dangerouslySetInnerHTML={{ __html: hero }} />;
};

const Decisions = () => (
  <div className="cap">
    <div><b>Example run</b>Supplier run · 19 Dec. Test case.</div>
    <div><b>Decisions</b><span className="dec dec-rel" />7 release <span className="dec dec-adj" />1 adjust <span className="dec dec-hold" />7 hold</div>
    <div><b>Ready to sign</b>8 payments on 3 rails</div>
    <div><b>Per run</b>about $0.03 and 45 s</div>
  </div>
);

function Banner() {
  return (
    <Board name="banner" w={1280} h={640} className="ab-banner">
      <div className="bn-l">
        <span className="logo"><Logo />Paylock</span>
        <h1 className="big">Every payment, reviewed.<span>Nothing pays unsigned.</span></h1>
        <p>Each supplier payment gets release, adjust or hold, with its reason and source. A named person signs before money moves.</p>
      </div>
      <div className="bn-r"><Hero /></div>
      <Decisions />
    </Board>
  );
}

function Cover() {
  return (
    <Board name="cover" w={1600} h={900} className="ab-banner ab-cover">
      <div className="bn-l">
        <Head tag="Built on TrueForge" />
        <h1 className="big">Every payment, reviewed.<span>Nothing pays unsigned.</span></h1>
        <p>Paylock sits between the bills in your accounting system and the money leaving your bank. Each supplier payment gets RELEASE, ADJUST or HOLD, with its reason and its source. Nothing is paid until a named person signs.</p>
      </div>
      <div className="bn-r"><Hero /></div>
      <Decisions />
    </Board>
  );
}

function Problem() {
  const t = globalRun.emails[0]!;
  const r6 = row(6), r7 = row(7), r5 = row(5), r9 = row(9), r10 = row(10);
  return (
    <Board name="problem" w={1600} h={900}>
      <Head tag="The problem" />
      <h2 className="sec">Supplier batches are signed on names and amounts.<span> That is how the wrong payment gets out.</span></h2>
      <div className="pb">
        <div className="pb-c">
          <div className="tagbar"><span>Bank-change fraud</span><span className="chip HOLD">HOLD</span></div>
          <h3>"We have changed banks."</h3>
          <p>An email from a lookalike domain asks to pay a new account. Urgent and confidential.</p>
          <div className="mail"><b>From:</b> <Marked text={t.from} marks={t.marks} /><br /><b>Reply-To:</b> <Marked text={t.replyTo ?? ''} marks={t.marks} /><br /><b>Auth:</b> <Marked text={t.auth} marks={t.marks} /><br /><br /><Marked text={t.body.split('\n\n')[1] ?? ''} marks={t.marks} /><br /><br /><Marked text={t.body.split('\n\n')[3] ?? ''} marks={t.marks} /></div>
          <div className="pb-f"><span className="mono">{r6.vendor}</span><span className="mono n">{money(r6.amount, r6.currency)}</span></div>
          <div className="cks">{r6.reasons.map((c) => <span key={c} className="ck">{c}</span>)}</div>
        </div>
        <div className="pb-c">
          <div className="tagbar"><span>Paying twice</span><span className="chip ADJ">ADJUST</span></div>
          <h3>Duplicates and open credit notes.</h3>
          <p>An invoice already paid goes out again, or the full amount is paid while a credit note is open.</p>
          <div className="mail">{r7.invoice}: paid 20-11-2026 by PMT-310331. In this run again for {money(r7.amount, r7.currency)}.<br /><br />{r5.invoice}: credit note CN-2207 for £750.00 is open. Pay {money(r5.payable, r5.currency)}, not {money(r5.amount, r5.currency)}.<br /><br />Paylock holds row 7 as a duplicate and pays row 5 at the reduced amount.</div>
          <div className="pb-f"><span className="mono">Rows 7 and 5</span><span className="mono n">hold, adjust</span></div>
          <div className="cks">{[...r7.reasons, ...r5.reasons].map((c) => <span key={c} className="ck">{c}</span>)}</div>
        </div>
        <div className="pb-c">
          <div className="tagbar"><span>Wrong account</span><span className="chip HOLD">HOLD</span></div>
          <h3>Bank details that don't match.</h3>
          <p>The account in the batch differs from the vendor record, or a large first payment goes to a vendor created last week.</p>
          <div className="mail">{r9.vendor}: IBAN and BIC in the run differ from the vendor master. No bank-change request on file.<br /><br />{r10.vendor}: created 02-12-2026. First payment {money(r10.amount, r10.currency)}, above the £10,000 limit.<br /><br />Paylock holds both until the change is confirmed on the phone number already on file.</div>
          <div className="pb-f"><span className="mono">Rows 9 and 10</span><span className="mono n">hold, hold</span></div>
          <div className="cks">{[...r9.reasons, ...r10.reasons].map((c) => <span key={c} className="ck">{c}</span>)}</div>
        </div>
      </div>
      <p className="fine">Examples from the test case Supplier run · 19 Dec. Not customer data.</p>
    </Board>
  );
}

const FLOW_STEPS: [string, string, BrandName[]?][] = [
  ['Bills in', 'Xero over OAuth, and supplier email forwarded to our SMTP receiver.', ['xero']],
  ['Code checks', 'C01–C27: amounts, tax, duplicates, bank details. Seconds, no model.'],
  ['Agent investigates', 'TrueForge session with the paylock MCP tools. Reads emails and invoices.', ['trueforge', 'claude', 'mcp']],
  ['A person signs', 'The approval is bound by hash to every row. Large totals need two people.'],
  ['Money moves', 'Wise for GBP, Airwallex for EUR, Increase for USD. Sandbox rails.', ['wise', 'airwallex', 'increase']],
  ['Books update', 'Paid bills marked in Xero, held ones noted with the reason. Every step audited.', ['xero', 'resend']],
];

function Flow() {
  const scene = useMemo(flowScene, []);
  return (
    <Board name="flow" w={1600} h={900}>
      <Head tag="How it runs" />
      <h2 className="sec">From bill to bank in one run.<span> Nothing moves without a signature.</span></h2>
      <svg className="fl-scene" viewBox="0 40 1540 400" role="img" aria-label="Flow: Xero and AP mailbox, code checks, TrueForge agent with paylock MCP, signed approval, payout rails, write-back to Xero and audit" dangerouslySetInnerHTML={{ __html: scene }} />
      <div className="fl-steps">
        {FLOW_STEPS.map(([h, p, ic]) => <div key={h}><b>{h}</b><p>{p}</p>{ic && <span className="fl-ic">{ic.map((n) => <Brand key={n} name={n} h={n === 'airwallex' ? 13 : 18} />)}</span>}</div>)}
      </div>
    </Board>
  );
}

function Control() {
  const acct = (a: string) => `…${a.slice(-4)}`;
  return (
    <Board name="control" w={1600} h={900}>
      <Head tag="The control" />
      <h2 className="sec">The signature covers what you saw.<span> Change a row and it no longer fits.</span></h2>
      <div className="ct">
        <div className="panel ct-card">
          <div className="tagbar"><span>Release approval · Supplier run · 19 Dec</span><em>{signed.length} payments</em></div>
          <table className="board ct-t">
            <thead><tr><th>#</th><th>Vendor</th><th>Account</th><th className="is-r">Pays</th></tr></thead>
            <tbody>{signed.map((r) => <tr key={r.rowId}><td className="rid">{r.rowId}</td><td>{r.vendor}</td><td className="mono">{acct(r.account)}</td><td className="n">{money(r.payable, r.currency)}</td></tr>)}</tbody>
          </table>
          <div className="ct-tot"><span className="mono">Total</span><b className="mono">{moneyList(signed.map((r) => ({ amount: r.payable, currency: r.currency })))}</b></div>
          <div className="hash">sha256 7c41d2a90b3e…e09b<br />bound to vendor, amount, masked account and total</div>
          <div className="ct-sign">
            <div><span className="mono">First signer</span><b>Approver, signed in</b><span className="chip REL">SIGNED</span></div>
            <div><span className="mono">Second signer</span><b>A different person</b><span className="chip">ABOVE LIMIT</span></div>
          </div>
        </div>
        <div className="ct-tiles">
          <div className="t"><b>Bound by hash</b><p>Vendor, amount, masked account and total. Edit any of them and the signature is void.</p><small>Approval card</small></div>
          <div className="t"><b>Two people for large totals</b><p>Above the limit, a second signed-in approver must sign. Not the same person.</p><small>Dual approval</small></div>
          <div className="t"><b>Holds only go up</b><p>The model can add a hold. It can never remove one that code raised.</p><small>Agent limits</small></div>
          <div className="t"><b>Never pays on its own</b><p>If the agent stalls, the board is finalised from code after 6 minutes. It still waits for a person.</p><small>Watchdog</small></div>
        </div>
      </div>
    </Board>
  );
}

function Results() {
  return (
    <Board name="results" w={1600} h={900}>
      <Head tag="Results" />
      <h2 className="sec">Measured on synthetic test data.<span> 19 test cases, 198 payments.</span></h2>
      <div className="flood">
        <div className="l">
          <div className="tagbar"><span>Live agent, Claude Haiku</span><em>synthetic test data</em></div>
          <div className="num">0 of 81<small>risky payments released</small></div>
          <p>Each case is a payment run with known right answers: bank-change fraud, duplicates, credit notes, bank mismatches, new vendors and clean payments.</p>
        </div>
        <div className="r">
          <div><b>198 / 198</b><span>payments decided correctly</span></div>
          <div><b>~$0.03</b><span>model cost per run</span></div>
          <div><b>~45 s</b><span>per run, with the agent</span></div>
          <div><b>≤ 1.9 ms</b><span>API p95 at 2,000 runs, 50k audit rows</span></div>
        </div>
      </div>
      <div className="rs-more">
        <div><b>0 / 81</b><span>Rules only, no model. 178 of 198 fully correct.</span></div>
        <div><b>0 / 48</b><span>False releases on the hard suite, Haiku.</span></div>
        <div><b>3 runs</b><span>Fraud-week case repeated: identical decisions each time.</span></div>
        <div><b>15 / 15</b><span>Global run sample, GBP, EUR and USD.</span></div>
      </div>
      <p className="fine">Synthetic test data, December 2026. No real money moved.</p>
    </Board>
  );
}

interface Tile { t: string; s: string; icons?: BrandName[] }
interface Stage { k: string; f: keyof typeof FACES; tiles: Tile[]; dark?: boolean }
const ARCH: Stage[] = [
  { k: 'Inputs', f: 'CBM', tiles: [{ t: 'Xero', s: 'OAuth. Bills, vendors, bank details', icons: ['xero'] }, { t: 'AP mailbox', s: 'Forwarded to our SMTP receiver' }, { t: 'Folder upload', s: 'Fallback for other exports' }] },
  { k: 'Paylock API', f: 'CBM', tiles: [{ t: 'node:http', s: 'Agent API, live events (SSE)', icons: ['nodejs'] }, { t: 'Better Auth', s: 'Email code, roles', icons: ['betterAuth'] }, { t: 'SQLite', s: 'Runs, audit, vendor index', icons: ['sqlite'] }] },
  { k: 'Code checks', f: 'CB', tiles: [{ t: 'C01–C27', s: 'Money, tax, duplicates, bank', icons: ['typescript'] }, { t: '@paylock/core', s: 'Deterministic, no model' }, { t: 'Country packs', s: 'India first: TDS, GST, IFSC' }] },
  { k: 'TrueForge session', f: 'DEEP', dark: true, tiles: [{ t: 'paylock-agent', s: 'Subagent per risky vendor', icons: ['trueforge'] }, { t: 'Claude Haiku', s: 'Through the TrueFoundry gateway', icons: ['claude', 'truefoundry'] }, { t: 'paylock MCP', s: '18 tools: board, gate, release, mail, bank', icons: ['mcp'] }] },
  { k: 'Approval gate', f: 'INK', dark: true, tiles: [{ t: 'Hash-bound card', s: 'Vendor, amount, account, total' }, { t: 'Dual approval', s: 'Second person above the limit' }, { t: 'Roles', s: 'Owner, approver, clerk' }] },
  { k: 'Payout rails', f: 'DG', tiles: [{ t: 'Wise', s: 'GBP', icons: ['wise'] }, { t: 'Airwallex', s: 'EUR', icons: ['airwallex'] }, { t: 'Increase', s: 'USD, ACH and wire', icons: ['increase'] }] },
  { k: 'Books and records', f: 'CBM', tiles: [{ t: 'Xero write-back', s: 'Paid, or held with the reason', icons: ['xero'] }, { t: 'Resend', s: 'Supplier queries, notices', icons: ['resend'] }, { t: 'Audit trail', s: 'Every step, with a hash' }] },
];

const Cube = ({ f }: { f: keyof typeof FACES }) => <svg className="cube" viewBox="0 0 60 56" aria-hidden="true" dangerouslySetInnerHTML={{ __html: cubeIcon(FACES[f]) }} />;

function Arch({ tall }: { tall?: boolean }) {
  return (
    <Board name={tall ? 'architecture-tall' : 'architecture'} w={tall ? 1000 : 1400} h={tall ? 1640 : 860} className={`ar${tall ? ' ar-tall' : ''}`}>
      <Head tag="Architecture" />
      <h2 className="sec">How Paylock is built.<span> Code decides the numbers. The model reads. A person signs.</span></h2>
      <div className="ar-band"><Brand name="react" h={22} /><Brand name="vite" h={22} /><b>Web app</b><span>React + Vite. Board, approvals, agent session, audit. Live over SSE.</span></div>
      <div className="ar-cols">
        {ARCH.map((st, i) => (
          <div key={st.k} className={`ar-col${st.dark ? ' dk' : ''}${st.k === 'TrueForge session' ? ' ar-tf' : ''}`}>
            <div className="ar-h"><Cube f={st.f} /><span>{st.k}</span>{i < ARCH.length - 1 && <i className="ar-arrow" aria-hidden />}</div>
            {st.tiles.map((t) => (
              <div className="ar-t" key={t.t}>
                <b>{t.icons?.map((n) => <Brand key={n} name={n} h={n === 'airwallex' ? 14 : 18} />)}{t.icons?.includes('airwallex') ? null : <span>{t.t}</span>}</b>
                <small>{t.s}</small>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="ar-band ar-host"><Brand name="caddy" h={20} /><b>paylock.ml.run</b><span>Caddy in front of the web app and API on one small server. Node 26, TypeScript, npm workspaces.</span></div>
    </Board>
  );
}

// hi: a 2x capture of a 1440x900 viewport; crop values stay in CSS pixels.
const SHOTS: { name: string; file: string; path: string; x: number; y: number; w: number; h: number; hi?: boolean }[] = [
  { name: 'screen-landing', file: '01-landing.png', path: 'paylock.ml.run', x: 0, y: 0, w: 1440, h: 900 },
  { name: 'screen-runs', file: '02-runs.png', path: 'paylock.ml.run/app/runs', x: 0, y: 0, w: 1440, h: 560 },
  { name: 'screen-connect', file: '03-connect.png', path: 'paylock.ml.run/app/new', x: 224, y: 0, w: 1216, h: 868 },
  { name: 'screen-run', file: '06-run-awaiting.png', path: 'paylock.ml.run/app/runs/…', x: 0, y: 0, w: 1440, h: 782 },
  { name: 'screen-approvals', file: '07-approvals.png', path: 'paylock.ml.run/app/approvals', x: 0, y: 0, w: 1440, h: 400 },
  { name: 'screen-audit', file: '09-audit.png', path: 'paylock.ml.run/app/audit', x: 0, y: 0, w: 1440, h: 680 },
  { name: 'screen-sign', file: 'sign-dialog-1.png', path: 'paylock.ml.run/app/approvals', x: 310, y: 24, w: 820, h: 852, hi: true },
  { name: 'screen-review', file: 'run-review.png', path: 'paylock.ml.run/app/runs/…', x: 240, y: 0, w: 1200, h: 858, hi: true },
  { name: 'screen-vendor', file: 'vendor-drawer.png', path: 'paylock.ml.run/app/vendors', x: 240, y: 0, w: 1200, h: 840, hi: true },
  { name: 'screen-inbox', file: 'inbox.png', path: 'paylock.ml.run/app/inbox', x: 240, y: 0, w: 1200, h: 492, hi: true },
  { name: 'screen-payouts', file: 'payouts.png', path: 'paylock.ml.run/app/payouts', x: 240, y: 0, w: 1200, h: 900, hi: true },
];

function Shot({ s }: { s: (typeof SHOTS)[number] }) {
  const pad = 32;
  return (
    <Board name={s.name} w={s.w + pad * 2 + 2} h={s.h + pad * 2 + 41} className="ab-shot">
      <div className="win">
        <div className="tagbar"><span>{s.path}</span><em>Xero demo company · sandbox rails</em></div>
        <div className="win-img" style={{ width: s.w, height: s.h }}><img src={`/press-shots/${s.file}`} alt="" style={{ left: -s.x, top: -s.y, width: s.hi ? 1440 : undefined }} /></div>
      </div>
    </Board>
  );
}

export default function Press() {
  useEffect(() => { document.title = 'Paylock press kit'; document.body.classList.add('press'); return () => document.body.classList.remove('press'); }, []);
  return (
    <main className="press-list">
      <Banner /><Cover /><Problem /><Flow /><Control /><Results /><Arch /><Arch tall />
      {SHOTS.map((s) => <Shot key={s.name} s={s} />)}
    </main>
  );
}
