/**
 * Confirmations with a promise API. ConfirmProvider is mounted once in App.
 *   const confirm = useConfirm();   // or: import { confirm } from '../../components'
 *   if (await confirm({ title: 'Remove Ana?', body: 'She loses access now.', confirmLabel: 'Remove', tone: 'danger' })) remove();
 *   await confirm({ title: 'Reject run?', tone: 'danger', typeToConfirm: 'REJECT', action: () => api.reject(id) });
 *   action runs inside the dialog (busy state; a thrown error is shown and the dialog stays). Danger needs a click on the confirm button: Cancel has focus, Enter does not submit, no backdrop close.
 */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Input } from './Input';

export interface ConfirmOptions {
  title: ReactNode;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  /** The person must type this exact text before the confirm button enables. */
  typeToConfirm?: string;
  /** Runs before the dialog closes; resolves true only if it succeeds. */
  action?: () => unknown | Promise<unknown>;
}
type ConfirmFn = (o: ConfirmOptions) => Promise<boolean>;

const Ctx = createContext<ConfirmFn | null>(null);
let mounted: ConfirmFn | null = null;

export function confirm(o: ConfirmOptions): Promise<boolean> {
  if (!mounted) return Promise.reject(new Error('ConfirmProvider is not mounted'));
  return mounted(o);
}

export function useConfirm(): ConfirmFn {
  const fn = useContext(Ctx);
  if (!fn) throw new Error('useConfirm needs ConfirmProvider');
  return fn;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [cur, setCur] = useState<{ o: ConfirmOptions; resolve: (v: boolean) => void; key: number } | null>(null);
  const seq = useRef(0);
  const ask = useCallback<ConfirmFn>((o) => new Promise((resolve) => setCur((prev) => { prev?.resolve(false); return { o, resolve, key: ++seq.current }; })), []);
  useEffect(() => { mounted = ask; return () => { if (mounted === ask) mounted = null; }; }, [ask]);
  const done = (v: boolean) => { cur?.resolve(v); setCur(null); };
  return (
    <Ctx.Provider value={ask}>
      {children}
      {cur && <ConfirmDialog key={cur.key} open {...cur.o} onConfirm={() => done(true)} onCancel={() => done(false)} />}
    </Ctx.Provider>
  );
}

/** The bare dialog, for callers that hold open state themselves. */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', typeToConfirm, action, onConfirm, onCancel }:
  ConfirmOptions & { open: boolean; onConfirm: () => void; onCancel: () => void }) {
  const danger = tone === 'danger';
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const ready = !typeToConfirm || typed === typeToConfirm;
  const go = async () => {
    if (!ready || busy) return;
    if (!action) { onConfirm(); return; }
    setBusy(true); setError(null);
    try { await action(); onConfirm(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onCancel} title={title} size="sm" role="alertdialog" busy={busy} error={error}
      closeOnBackdrop={!danger} initialFocus={danger ? cancelRef : okRef} {...(danger ? {} : { onSubmit: () => void go() })}
      footer={<>
        <Button ref={cancelRef} onClick={onCancel} disabled={busy}>{cancelLabel}</Button>
        <Button ref={okRef} type={danger ? 'button' : 'submit'} onClick={danger ? () => void go() : undefined} variant={danger ? 'danger' : 'primary'} loading={busy} disabled={!ready}>{confirmLabel}</Button>
      </>}>
      {body && <div className="ui-confirm-body">{body}</div>}
      {typeToConfirm && (
        <div className="ui-confirm-type">
          <label htmlFor={`${id}x`}>Type <b className="ui-kbd">{typeToConfirm}</b> to confirm</label>
          <Input id={`${id}x`} value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} disabled={busy} />
        </div>
      )}
    </Dialog>
  );
}
