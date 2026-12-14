import { useEffect, useMemo, useState, type KeyboardEvent, type ReactElement } from 'react';
import { globalRun, type SampleRow } from './example';
import { money } from '../lib/format';
import { Link } from '../lib/router';
import { Marked } from '../app/ui';
import { decoScene, heroScene } from './iso';

const Logo = () => (
  <svg viewBox="0 0 26 26" aria-hidden="true"><path d="M13 2 23 7.5v11L13 24 3 18.5v-11z" fill="#2340ff" /><path d="M13 2 23 7.5 13 13 3 7.5z" fill="#a3b2ff" /><path d="M13 13v11L3 18.5v-11z" fill="#2340ff" /><path d="M13 13v11l10-5.5v-11z" fill="#1428b8" /></svg>
);

const DCLS = { RELEASE: 'REL', ADJUST: 'ADJ', HOLD: 'HOLD' } as const;
const Chip = ({ d }: { d: SampleRow['decision'] }) => <span className={`chip ${DCLS[d]}`}>{d}</span>;

const tallis = globalRun.emails[0]!;
const rows = globalRun.rows;

/** The bank portal's view of the batch: names and amounts. */
function Portal() {
  const lines = rows.filter((r) => [5, 6, 7, 10].includes(r.rowId));
  return (
    <table className="portal">
      <caption>What the approver sees in the bank portal</caption>
      <tbody>
        {lines.map((r) => (
          <tr key={r.rowId} className={r.rowId === 6 ? 'hit' : ''}>
            <td><span className="tick" aria-hidden /></td>
            <td>{r.vendor}</td>
            <td className="n">{money(r.amount, r.currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Problem() {
  const head = `From: ${tallis.from}\nReply-To: ${tallis.replyTo ?? ''}\nAuth: ${tallis.auth}\nSubject: ${tallis.subject}`;
  const body = tallis.body.split('\n\n').slice(1, 4).join('\n\n');
  return (
    <section id="problem">
      <div className="wrap">
        <span className="tag">The problem</span>
        <h2 className="sec">Supplier batches are signed on names and amounts.<span> That is how the wrong payment gets out.</span></h2>
        <p className="sub">Most companies pay suppliers in batches. The clerk builds the batch in the accounting system. The controller approves it in the bank portal, where each line is a name and an amount. No invoice, no email, no vendor history. Three things get through that way.</p>
        <div className="two">
          <div className="ctl probs">
            <div className="c"><div className="tagbar"><span>Bank-change fraud</span></div><h3>"We have changed banks."</h3><p>An email from a lookalike domain asks to pay a new account. Often one large payment, marked urgent and confidential.</p></div>
            <div className="c"><div className="tagbar"><span>Paying twice</span></div><h3>Duplicates and open credit notes.</h3><p>An invoice that was already paid goes out again, or the full amount is paid while a credit note is still open.</p></div>
            <div className="c"><div className="tagbar"><span>Wrong account</span></div><h3>Bank details that don't match.</h3><p>The account in the batch differs from the vendor record, or a large first payment goes to a vendor created last week.</p></div>
          </div>
          <div className="panel">
            <div className="tagbar"><span>Example: row 6 of Supplier run · 19 Dec</span><em>test case</em></div>
            <div className="ev">
              <Portal />
              <p className="sm2">Behind the £14,700.00 line, in the AP mailbox:</p>
              <div className="mail"><Marked text={head} marks={['billing@tallis-analytics.example', 'martin.hale@tallis-mail.example', 'spf=fail', 'dmarc=fail', 'URGENT']} />{'\n\n'}<Marked text={body} marks={tallis.marks} /></div>
              <dl className="kv">
                <dt>On file</dt><dd>tallisanalytics.example, account ending 3344. The email is from tallis-analytics.example and replies go to a third domain.</dd>
                <dt>Paylock</dt><dd><span className="chip HOLD">HOLD</span> <span className="mono sm3">UNVERIFIED_BANK_CHANGE, SOCIAL_ENGINEERING</span><br />Asks Tallis to confirm by phone, on the number already on file.</dd>
              </dl>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const STEPS: { title: string; text: string; art: ReactElement }[] = [
  {
    title: 'Connect once',
    text: 'Connect the accounting system for bills, vendors and bank details. Forward the AP mailbox to a Paylock address. Connect the payout rail.',
    art: <ul className="art-l"><li><b>Xero</b><i className="ok">connected</i></li><li><b>AP mailbox</b><i>ap-alderwick@in.paylock.example</i></li><li><b>Airwallex</b><i>GBP, EUR</i></li><li><b>Increase</b><i>USD</i></li></ul>,
  },
  {
    title: 'A run starts by itself',
    text: 'When bills are marked ready to pay, or on payment day. Uploading exports from Tally or SAP stays as a fallback.',
    art: <ul className="art-l"><li><b>Fri 19 Dec, 07:30</b><i>payment day</i></li><li><b>15 bills</b><i>ready to pay</i></li><li><b>Supplier run · 19 Dec</b><i className="ok">started</i></li></ul>,
  },
  {
    title: 'Code checks, the agent investigates',
    text: '27 checks in code decide the numbers. The agent reads the emails and invoices on TrueForge. It can add a hold, never remove one.',
    art: <ul className="art-l">{[6, 5, 1].map((id) => { const r = rows.find((x) => x.rowId === id)!; return <li key={id}><b>{r.vendor.replace(/ (Ltd|Services Ltd|Packaging Ltd)$/, '')}</b><Chip d={r.decision} /></li>; })}</ul>,
  },
  {
    title: 'The approver is notified',
    text: 'By email and in the app. Each hold comes with its reason and source. Supplier emails the agent drafted wait for a yes.',
    art: <div className="art-m"><span>To: finance controller</span><b>Supplier run · 19 Dec: 15 payments, 7 held</b><span>8 ready to sign. 7 held, with reasons.</span></div>,
  },
  {
    title: 'Sign the approval',
    text: 'The signature is bound by hash to vendors, amounts, masked accounts and the total. Change a row and it no longer fits. Above the limit, a second person signs.',
    art: <div className="art-m hashy"><b>Release 8 payments</b><span>GBP 34,214.00 + EUR 21,425.50 + USD 7,250.00</span><span>sha256 7c41d2a90b3e…e09b</span></div>,
  },
  {
    title: 'Money moves, the books update',
    text: 'Payouts go out on Airwallex, Increase or Wise. Each bill is marked paid in the accounting system, or held with the reason.',
    art: <ul className="art-l"><li><b>Airwallex</b><i>£34,214.00, €21,425.50 sent</i></li><li><b>Increase</b><i>$7,250.00 sent</i></li><li><b>Xero</b><i className="ok">8 paid, 7 held</i></li></ul>,
  },
];

function How() {
  return (
    <section id="how">
      <div className="wrap">
        <span className="tag">How it works</span>
        <h2 className="sec">How it runs in a company.<span> Connect once. Sign each run.</span></h2>
        <div className="steps six">
          {STEPS.map((s, i) => (
            <div className="step" key={s.title}>
              <div className="tagbar"><span>Step {i + 1}</span></div>
              <div className="art">{s.art}</div>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </div>
          ))}
        </div>
        <div className="between">
          <div>
            <div className="tagbar"><span>Between runs</span></div>
            <h3>A bank-change email flags the vendor at once.</h3>
            <p>Forwarded supplier email is checked as it arrives. When a supplier writes that its bank has changed, the vendor is flagged straight away and the approver is told. The next run holds any payment to that vendor until someone confirms the change on the phone number already on file.</p>
          </div>
          <div className="notice">
            <span className="mono sm3">Notification · 10 Dec, 16:42</span>
            <b>Tallis Analytics Ltd flagged</b>
            <span>A bank-change email came from tallis-analytics.example, not the domain on file. Payments to this vendor are held until the change is confirmed by phone.</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Board() {
  const [cur, setCur] = useState(6);
  const x = rows.find((r) => r.rowId === cur)!;
  const mail = x.email ? globalRun.emails.find((e) => e.file === x.email) : undefined;
  const pick = (id: number) => setCur(id);
  const key = (e: KeyboardEvent<HTMLTableRowElement>, id: number) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(id); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows[rows.findIndex((r) => r.rowId === id) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (n) { pick(n.rowId); (e.currentTarget.parentElement?.querySelector(`[data-id="${n.rowId}"]`) as HTMLElement | null)?.focus(); }
    }
  };
  return (
    <section id="board">
      <div className="wrap">
        <span className="tag">Decision board</span>
        <h2 className="sec">Every row has a verdict.<span> Every verdict has a source.</span></h2>
        <p className="sub">Click a payment. The panel shows the reason, the check that fired and the file or email it came from.</p>
        <div className="two">
          <div className="panel">
            <div className="tagbar"><span>Supplier run · 19 Dec</span><em>15 payments</em></div>
            <div className="tw">
              <table className="board">
                <thead><tr><th>#</th><th>Vendor</th><th style={{ textAlign: 'right' }}>Amount</th><th>Decision</th><th>Reasons</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.rowId} data-id={r.rowId} className={`row${r.rowId === cur ? ' sel' : ''}`} tabIndex={0} aria-selected={r.rowId === cur} onClick={() => pick(r.rowId)} onKeyDown={(e) => key(e, r.rowId)}>
                      <td className="rid">{r.rowId}</td><td>{r.vendor}</td><td className="n">{money(r.amount, r.currency)}</td><td><Chip d={r.decision} /></td>
                      <td className="rc">{r.reasons.length ? r.reasons.map((c) => <div key={c}>{c}</div>) : 'none'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="panel">
            <div className="tagbar"><span>Evidence, row {x.rowId}</span><Chip d={x.decision} /></div>
            <div className="ev">
              <h4>{x.vendor}</h4>
              <div className="amt">{money(x.amount, x.currency)}{x.decision === 'ADJUST' ? `, pay ${money(x.payable, x.currency)}` : ''}</div>
              {mail && mail.marks.length > 0 && <div className="mail"><b>From:</b> <Marked text={mail.from} marks={mail.marks} />{mail.replyTo && <><br /><b>Reply-To:</b> <Marked text={mail.replyTo} marks={mail.marks} /></>}<br /><b>Subject:</b> {mail.subject}</div>}
              <dl className="kv">
                <dt>Why</dt><dd>{x.why}</dd>
                <dt>Source</dt><dd className="mono" style={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>{x.sources.join(', ')}</dd>
                <dt>Checks</dt><dd><div className="cks">{x.reasons.length === 0 && <span className="ck">27 passed</span>}{x.agentHold && <span className="ck ag">Agent hold</span>}{x.reasons.map((c) => <span key={c} className="ck">{c}</span>)}</div></dd>
              </dl>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Agent() {
  return (
    <section id="agent">
      <div className="wrap">
        <span className="tag">Agent session</span>
        <h2 className="sec">The agent investigates.<span> You approve the tool calls that matter.</span></h2>
        <p className="sub">Code runs the 27 checks. The agent reads emails and invoices, and starts a subagent for each suspicious vendor. Sending a supplier email, releasing money or changing a bank account pauses for approval.</p>
        <div className="agent">
          <div className="term">
            <div className="tagbar"><span>Agent session</span><em className="tf">TrueForge</em></div>
            <ol>
              {globalRun.session.slice(0, 11).map(([tm, , name, out, kind], i) => (
                <li key={i} className={kind === 'sa' ? 'sub2' : ''}>
                  <span className="t">{tm}</span><span><b>{name}</b><span className="o">{out}</span></span>
                  {kind === 'ap' ? <span className="badge ap">Needs approval</span> : kind === 'h' ? <span className="badge hold">Hold</span> : kind === 'ok' ? <span className="badge ok">Done</span> : <span className="badge">Subagent</span>}
                </li>
              ))}
            </ol>
          </div>
          <div className="appr">
            <div className="tagbar"><span>Tool approval</span><em className="tf">TrueForge</em></div>
            <div className="body">
              <h4>send_supplier_query</h4>
              <p style={{ marginTop: 8, fontSize: 15, color: '#222' }}>To Tallis Analytics Ltd, at the address in the vendor master. Asks them to confirm the bank change by phone, on +44 113 496 0105. Not the address in the email.</p>
              <div className="hash">args vendor=V105 rows=6<br />requested by the agent, turn 8</div>
              <div className="btns"><Link className="btn pri sm" to="/app/approvals">Approve call</Link><Link className="btn sec sm" to="/app/approvals">Reject</Link></div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Landing() {
  const hero = useMemo(heroScene, []);
  const deco = useMemo(decoScene, []);
  useEffect(() => {
    document.title = 'Paylock: every supplier payment, checked before it pays';
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

  return (
    <div id="landing">
      <nav className="top" aria-label="Site">
        <div className="wrap">
          <Link className="logo" to="/"><Logo />Paylock</Link>
          <ul>
            <li><a href="#problem">Problem</a></li><li><a href="#how">How it works</a></li><li><a href="#checks">Checks</a></li><li><a href="#security">Security</a></li>
          </ul>
          <div className="r"><Link to="/app/runs">Sign in</Link><Link className="btn pri sm" to="/app/runs">Open the workspace</Link></div>
        </div>
      </nav>

      <header className="hero" id="product">
        <div className="wrap">
          <a className="pill" href="#how"><i />Built for the TrueForge Forge-a-thon</a>
          <h1 className="big">Every payment, reviewed.<span>Nothing pays unsigned.</span></h1>
          <div className="stage">
            <div className="lead">
              <p>Paylock sits between the bills in your accounting system and the money leaving your bank. Each supplier payment gets RELEASE, ADJUST or HOLD, with its reason and its source. Nothing is paid until a named person signs.</p>
              <div className="cta"><Link className="btn pri" to="/app/runs">Open the workspace</Link><a className="btn sec" href="#how">See how it works</a></div>
            </div>
            <svg className="iso" viewBox="170 30 900 620" role="img" aria-label="Isometric view of Supplier run · 19 Dec: 7 held, 1 adjusted, 7 released, one large first payment to a new vendor" dangerouslySetInnerHTML={{ __html: hero }} />
          </div>
          <div className="cap">
            <div><b>Example run</b>Supplier run · 19 Dec, 15 payments. An illustration from a test case, not your data.</div>
            <div><b>Decisions</b><span className="dec" style={{ background: 'var(--rel)' }} />7 release <span className="dec" style={{ background: 'var(--adj)', marginLeft: 8 }} />1 adjust <span className="dec" style={{ background: 'var(--hold)', marginLeft: 8 }} />7 hold</div>
            <div><b>Ready to sign</b>8 payments on 3 rails</div>
            <div><b>Per run</b>about $0.03 and 45 s</div>
          </div>
          <div className="mosaic" aria-label="Connects to">
            <div className="t">Xero<small>Accounting</small></div>
            <div className="t">QuickBooks<small>Accounting</small></div>
            <div className="t">AP mailbox<small>Forwarded email</small></div>
            <div className="t">Airwallex<small>Payouts: GBP, EUR, USD</small></div>
            <div className="t">Increase<small>Payouts: USD ACH, wire</small></div>
            <div className="t">Wise<small>Payouts: GBP, EUR</small></div>
          </div>
        </div>
      </header>

      <Problem />
      <How />

      <section id="checks">
        <div className="wrap">
          <span className="tag">Checks</span>
          <h2 className="sec">Checks that work anywhere.<span> Rule packs for each country.</span></h2>
          <p className="sub">Universal checks run on every payment run. Country packs add local rules on top. The India pack, with TDS, GST and IFSC, is the first one shipped.</p>
          <div className="mosaic" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
            <div className="t">Bank-change fraud<small>Universal</small></div>
            <div className="t">Lookalike sender domains<small>Universal</small></div>
            <div className="t">Instructions aimed at the AI<small>Universal, agent</small></div>
            <div className="t">Duplicate invoices<small>Universal</small></div>
            <div className="t">Shared bank accounts<small>Universal</small></div>
            <div className="t">Bank details vs vendor master<small>Universal</small></div>
            <div className="t">Large first payment, new vendor<small>Universal</small></div>
            <div className="t">Open credit notes<small>Universal</small></div>
            <div className="t wide-t"><span>India pack: TDS, GST, IFSC</span><small style={{ color: '#d3dbff' }}>First country pack shipped</small></div>
          </div>
        </div>
      </section>

      <Board />
      <Agent />

      <section id="security">
        <div className="wrap">
          <span className="tag">Control</span>
          <h2 className="sec">Five rules the product keeps.<span> No exceptions.</span></h2>
          <div className="ctl">
            <div className="c fl"><div className="tagbar"><span>Sign-off</span></div><h3>Nothing pays without a named sign-off.</h3><p>The approval is bound by hash to vendor, amount, masked account and total. Large totals need a second approver.</p></div>
            <div className="c"><div className="tagbar"><span>Sources</span></div><h3>Every figure shows its source.</h3><p>File, page, row or email, next to the number. No figure appears without one.</p></div>
            <div className="c"><div className="tagbar"><span>Doubt</span></div><h3>When unsure, hold and say why.</h3><p>The agent can add a hold. It can never remove one.</p></div>
            <div className="c"><div className="tagbar"><span>Division of work</span></div><h3>Code does the maths. AI does the reading.</h3><p>Amounts, bank matches, duplicates and country rules are deterministic. Emails, invoices and statements are read by the model.</p></div>
            <div className="c last"><div className="tagbar"><span>Transparency</span><em>Watchdog: 6 minutes</em></div><h3>Show the work.</h3><p>The agent session, tool calls and audit trail are in the product. If the agent stalls, the board is finalised from code after 6 minutes. It never releases on its own.</p></div>
          </div>
        </div>
      </section>

      <section id="tests" className="tests">
        <div className="wrap">
          <span className="tag">How we test it</span>
          <h3>Measured on 19 synthetic test cases.</h3>
          <p>Each case is a payment run with known right answers: bank-change fraud, duplicates, credit notes, bank mismatches, new vendors and clean payments. We run the live agent on all of them and compare every decision.</p>
          <div className="cap">
            <div><b>Decided correctly</b>198 of 198 payments</div>
            <div><b>Risky released</b>0 of 81</div>
            <div><b>Safe held</b>0 of 156</div>
            <div><b>Per run</b>about $0.03 and 45 s</div>
          </div>
          <p className="fine">Synthetic test data, December 2026. No real money moved.</p>
        </div>
      </section>

      <div className="final">
        <svg className="deco" viewBox="0 0 420 300" aria-hidden="true" dangerouslySetInnerHTML={{ __html: deco }} />
        <div className="wrap">
          <h2>Check the run before it pays.<span>Sign only what you checked.</span></h2>
          <div className="btns"><Link className="btn wh" to="/app/runs">Open the workspace</Link><Link className="btn ol" to="/app/new">Connect your books</Link></div>
        </div>
      </div>
      <footer>
        <div className="wrap">
          <div><Link className="logo" to="/">Paylock</Link><p style={{ marginTop: 12, color: '#333', maxWidth: '30ch' }}>Supplier payment control for finance teams, in any currency. Country rule packs on top.</p></div>
          <div><h5>Product</h5><ul><li><a href="#board">Decision board</a></li><li><a href="#agent">Agent session</a></li><li><Link to="/app/runs">Workspace</Link></li></ul></div>
          <div><h5>Read</h5><ul><li><a href="#problem">The problem</a></li><li><a href="#how">How it works</a></li><li><a href="#tests">How we test it</a></li></ul></div>
          <div><h5>Status</h5><ul><li>Sandbox and test payouts only</li><li>Runs on TrueForge</li></ul></div>
        </div>
        <div className="legal"><div className="wrap">Paylock. Payouts run on sandbox rails. Not affiliated with TrueFoundry.</div></div>
      </footer>
    </div>
  );
}
