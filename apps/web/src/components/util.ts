import { useEffect, useLayoutEffect, useRef } from 'react';

export const cx = (...c: (string | false | null | undefined)[]): string => c.filter(Boolean).join(' ');

export const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export const FOCUSABLE = 'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"]),[contenteditable=true]';

export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true');
}

/** Typeahead buffer per APG: chars typed within 500 ms build one search string; a repeated single char cycles. */
export function useTypeahead() {
  const buf = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (key: string, labels: string[], from: number, enabled: (i: number) => boolean): number => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { buf.current = ''; }, 500);
    buf.current += key.toLowerCase();
    const q = buf.current;
    const same = q.split('').every((c) => c === q[0]);
    const term = same ? q[0]! : q;
    const start = same || q.length === 1 ? from + 1 : from;
    const n = labels.length;
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      if (enabled(i) && labels[i]!.toLowerCase().startsWith(term)) return i;
    }
    return -1;
  };
}

/** Closes on pointerdown outside every given element. */
export function useOutside(open: boolean, els: () => (Element | null | undefined)[], onOutside: () => void) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!els().some((el) => el?.contains(t))) cb.current();
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [open, els]);
}

/** Set while a modal moves focus in on its own, so a tooltip on the first control does not pop open. */
export const tipGate = { quiet: false };
