import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { errText } from '../lib/errors';
import { changed } from '../lib/load';
import { AppLogo } from './Shell';

const RESEND_SECONDS = 60;
const EXPIRED = /expired|invalid otp|too many attempts/i;

function explain(e: unknown): string {
  const text = errText(e);
  if (/invite/i.test(text)) return 'Ask your workspace owner for an invite.';
  if (/expired/i.test(text)) return 'That code has expired. Ask for a new one.';
  if (/too many attempts/i.test(text)) return 'Too many wrong codes. Ask for a new one.';
  if (/invalid/i.test(text)) return 'That code is not right. Check the email and try again.';
  return text;
}

/** Email, then the six-digit code from the email. */
export function SignIn({ notice }: { notice?: string }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(notice ?? null);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => { if (step === 'code') codeRef.current?.focus(); }, [step]);

  const ask = async (e?: FormEvent) => {
    e?.preventDefault();
    const addr = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) { setErr('Enter your work email address.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.requestCode(addr);
      setStep('code'); setCode(''); setWait(RESEND_SECONDS);
    } catch (x) {
      const m = /wait (\d+) seconds/i.exec(errText(x));
      if (m) { setStep('code'); setWait(Number(m[1])); setErr(null); } else setErr(explain(x));
    }
    setBusy(false);
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) { setErr('The code is 6 digits.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.verifyCode(email.trim(), code.trim());
      changed();
    } catch (x) { setErr(explain(x)); setCode(''); }
    setBusy(false);
  };

  const expired = !!err && EXPIRED.test(err);

  return (
    <main className="signin">
      <div className="pn signin-box">
        <div className="tagbar"><span>Sign in</span><em>Paylock</em></div>
        <div className="pb">
          <div className="logo" style={{ marginBottom: 14 }}><AppLogo />Paylock</div>
          {step === 'email' ? (
            <form onSubmit={(e) => void ask(e)}>
              <h1>Sign in to your workspace</h1>
              <p className="hint" style={{ marginBottom: 14 }}>We email you a 6-digit code. No password.</p>
              <label className="fl" htmlFor="si-email">Work email</label>
              <input id="si-email" className="inp" style={{ width: '100%' }} type="email" autoComplete="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setErr(null); }} />
              {err && <p className="err" role="alert">{err}</p>}
              <div className="btns" style={{ marginTop: 14 }}><button className="b pri wide" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button></div>
            </form>
          ) : (
            <form onSubmit={(e) => void verify(e)}>
              <h1>Check your email</h1>
              <p className="hint" style={{ marginBottom: 14 }}>We sent a 6-digit code to <b>{email.trim()}</b>. It works once and expires in 10 minutes.</p>
              <label className="fl" htmlFor="si-code">Code</label>
              <input id="si-code" ref={codeRef} className="inp num" style={{ width: '100%', letterSpacing: '.3em', fontSize: 18 }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); setErr(null); }} />
              {err && <p className="err" role="alert">{err}</p>}
              <div className="btns" style={{ marginTop: 14 }}><button className="b pri wide" type="submit" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Sign in'}</button></div>
              <p className="hint" style={{ marginTop: 12 }}>
                {wait > 0 && !expired ? `You can ask for a new code in ${wait} seconds. ` : <button type="button" className="lnk" disabled={busy || wait > 0} onClick={() => void ask()}>Send a new code</button>}
                {' '}<button type="button" className="lnk" onClick={() => { setStep('email'); setErr(null); }}>Use a different email</button>
              </p>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
