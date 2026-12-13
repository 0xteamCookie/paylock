/**
 * Dialog: modal with focus trap, Esc, scroll lock and focus return.
 *   <Dialog open={open} onClose={close} title="Rename run" size="sm" onSubmit={save} busy={saving} error={err}
 *     footer={<><Button onClick={close}>Cancel</Button><Button type="submit" variant="primary" loading={saving}>Save</Button></>}>
 *     <Field label="Name"><Input name="name" data-autofocus /></Field>
 *   </Dialog>
 *   onSubmit wraps body and footer in a <form> (Enter submits; receives FormData). busy blocks Esc, backdrop and X. error shows an alert above the footer.
 */
import { useId, useRef, type FormEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './Button';
import { IconClose, IconWarn } from './icons';
import { useModal } from './useModal';
import { cx } from './util';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Turns the panel into a form; Enter submits. */
  onSubmit?: (data: FormData, e: FormEvent<HTMLFormElement>) => void;
  /** While true, the dialog cannot be closed. */
  busy?: boolean;
  error?: ReactNode;
  closeOnBackdrop?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}

export interface DialogProps extends ModalProps {
  size?: 'sm' | 'md' | 'lg';
  role?: 'dialog' | 'alertdialog';
  className?: string;
}

/** Shared frame for Dialog and Drawer. */
export function ModalFrame({ open, onClose, title, description, children, footer, onSubmit, busy = false, error, closeOnBackdrop = true, initialFocus, role = 'dialog', overlayClass, panelClass }:
  ModalProps & { role?: 'dialog' | 'alertdialog'; overlayClass?: string; panelClass: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const tryClose = () => { if (!busy) onClose(); };
  useModal(open, panel, tryClose, initialFocus);
  if (!open) return null;
  const inner = (
    <>
      <div className="ui-dialog-b">
        {description && <p id={`${id}d`} className="ui-dialog-d">{description}</p>}
        {children}
      </div>
      {error && <div className="ui-dialog-err" role="alert"><IconWarn /><div>{error}</div></div>}
      {footer && <div className="ui-dialog-f">{footer}</div>}
    </>
  );
  return createPortal(
    <div className={cx('ui-overlay', overlayClass)} onMouseDown={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) tryClose(); }}>
      <div ref={panel} data-modal="" role={role} aria-modal="true" aria-labelledby={`${id}t`} aria-describedby={description ? `${id}d` : undefined}
        aria-busy={busy || undefined} tabIndex={-1} className={panelClass}>
        <div className="ui-dialog-h">
          <h2 id={`${id}t`}>{title}</h2>
          <IconButton label="Close" size="sm" data-close="" disabled={busy} onClick={tryClose}><IconClose /></IconButton>
        </div>
        {onSubmit
          ? <form className="ui-dialog-form" onSubmit={(e) => { e.preventDefault(); if (!busy) onSubmit(new FormData(e.currentTarget), e); }}>{inner}</form>
          : inner}
      </div>
    </div>,
    document.body,
  );
}

export function Dialog({ size = 'md', className, ...p }: DialogProps) {
  return <ModalFrame {...p} panelClass={cx('ui-dialog', `ui-dialog-${size}`, className)} />;
}
