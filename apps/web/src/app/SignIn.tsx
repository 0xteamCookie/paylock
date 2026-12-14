import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Field, Input, toast } from '../components';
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
      toast.success(`Code sent to ${addr}.`);
    } catch (x) {
      const m = /wait (\d+) seconds/i.exec(errText(x));
      if (m) { setStep('code'); setWait(Number(m[1])); setErr(null); toast.info('A code was sent a moment ago. Check your email.'); } else setErr(explain(x));
    }
    setBusy(false);
  };

  const verify = async (value: string, e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(value)) { setErr('The code is 6 digits.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.verifyCode(email.trim(), value);
      toast.success('Signed in.');
      changed();
    } catch (x) { setErr(explain(x)); setCode(''); codeRef.current?.focus(); }
    setBusy(false);
  };

  const onCode = (raw: string) => {
    const v = raw.replace(/\D/g, '').slice(0, 6);
    setCode(v); setErr(null);
    if (v.length === 6) void verify(v);
  };

  const expired = !!err && EXPIRED.test(err);

  return (
    <main className="signin">
      <div className="pn signin-box">
        <div className="tagbar"><span>Sign in</span><em>Paylock</em></div>
        <div className="pb">
          <div className="logo signin-logo"><AppLogo />Paylock</div>
          {step === 'email' ? (
            <form onSubmit={(e) => void ask(e)} noValidate>
              <h1>Sign in to your workspace</h1>
              <p className="hint signin-lead">We email you a 6-digit code. No password.</p>
              <Field label="Work email" error={err} required>
                <Input type="email" name="email" autoComplete="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setErr(null); }} />
              </Field>
              <div className="btns signin-go"><Button type="submit" variant="primary" block loading={busy}>{busy ? 'Sending' : 'Email me a code'}</Button></div>
            </form>
          ) : (
            <form onSubmit={(e) => void verify(code, e)} noValidate>
              <h1>Check your email</h1>
              <p className="hint signin-lead">We sent a 6-digit code to <b>{email.trim()}</b>. It works once and expires in 10 minutes.</p>
              <Field label="Code" error={err} required>
                <Input ref={codeRef} className="otp" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} placeholder="000000" disabled={busy} value={code} onChange={(e) => onCode(e.target.value)} />
              </Field>
              <div className="btns signin-go"><Button type="submit" variant="primary" block loading={busy} disabled={code.length !== 6}>{busy ? 'Checking' : 'Sign in'}</Button></div>
              <div className="signin-alt">
                <Button size="sm" variant="ghost" disabled={busy || (wait > 0 && !expired)} onClick={() => void ask()}>{wait > 0 && !expired ? `Send a new code in ${wait}s` : 'Send a new code'}</Button>
                <Button size="sm" variant="ghost" onClick={() => { setStep('email'); setErr(null); setCode(''); }}>Use a different email</Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
