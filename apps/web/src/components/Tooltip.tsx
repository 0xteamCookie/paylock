/**
 * Tooltip: short supplementary text on hover (after a delay) and on keyboard focus; Esc hides it.
 *   <Tooltip content="Signed by two people"><Button>Approve</Button></Tooltip>
 *   The child must be one focusable element that forwards refs and props. Never put the only label of a control here.
 */
import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { Placement } from '@floating-ui/react-dom';
import { useAnchored } from './floating';
import { tipGate } from './util';

type Child = ReactElement<{ ref?: Ref<HTMLElement>; 'aria-describedby'?: string; onMouseEnter?: () => void; onMouseLeave?: () => void; onFocus?: () => void; onBlur?: () => void }>;

export function Tooltip({ content, children, placement = 'top', delay = 300 }: { content: ReactNode; children: Child; placement?: Placement; delay?: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fl = useAnchored(open, placement, { gap: 6 });
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open]);
  useEffect(() => () => clearTimeout(t.current), []);
  if (!isValidElement(children)) return children;
  const show = (now: boolean) => { clearTimeout(t.current); if (now) setOpen(true); else t.current = setTimeout(() => setOpen(true), delay); };
  const hide = () => { clearTimeout(t.current); setOpen(false); };
  const cp = children.props;
  return (
    <>
      {cloneElement(children, {
        ref: fl.refs.setReference,
        'aria-describedby': [cp['aria-describedby'], open ? id : undefined].filter(Boolean).join(' ') || undefined,
        onMouseEnter: () => { cp.onMouseEnter?.(); show(false); },
        onMouseLeave: () => { cp.onMouseLeave?.(); hide(); },
        onFocus: () => { cp.onFocus?.(); if (!tipGate.quiet) show(true); },
        onBlur: () => { cp.onBlur?.(); hide(); },
      })}
      {open && createPortal(<div ref={fl.refs.setFloating} style={fl.floatingStyles} id={id} role="tooltip" className="ui-tip">{content}</div>, document.body)}
    </>
  );
}
