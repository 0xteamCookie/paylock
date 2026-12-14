import { useEffect, useRef, type RefObject } from 'react';
import { focusables, tipGate } from './util';

let locks = 0;
let saved = '';

/** Modal behaviour shared by Dialog and Drawer: focus in, Tab trap, Esc, scroll lock, focus back on close. */
export function useModal(open: boolean, panel: RefObject<HTMLElement | null>, onClose: () => void, initialFocus?: RefObject<HTMLElement | null>) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    if (locks++ === 0) { saved = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    const el = panel.current;
    const first = initialFocus?.current ?? (el && (el.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(el).find((f) => !f.hasAttribute('data-close')))) ?? el;
    tipGate.quiet = true;
    first?.focus();
    tipGate.quiet = false;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!el || !isTop(el)) return;
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const fs = focusables(el);
      if (!fs.length) { e.preventDefault(); el.focus(); return; }
      const a = fs[0]!, z = fs[fs.length - 1]!;
      const cur = document.activeElement;
      if (e.shiftKey && (cur === a || cur === el || !el.contains(cur))) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && (cur === z || !el.contains(cur))) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (--locks === 0) document.body.style.overflow = saved;
      if (prev && document.contains(prev)) prev.focus();
    };
  }, [open, panel, initialFocus]);
}

/** Only the most recently opened modal reacts to keys. */
function isTop(el: HTMLElement): boolean {
  const all = document.querySelectorAll('[data-modal]');
  return all[all.length - 1] === el;
}
