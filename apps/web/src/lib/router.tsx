import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

const EVT = 'paylock:navigate';

export function navigate(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  window.dispatchEvent(new Event(EVT));
  if (!path.includes('#')) window.scrollTo(0, 0);
}

/** Path plus query string, so a query change re-renders too. */
export function usePath(): string {
  const [p, setP] = useState(location.pathname + location.search);
  useEffect(() => {
    const h = () => setP(location.pathname + location.search);
    window.addEventListener('popstate', h);
    window.addEventListener(EVT, h);
    return () => { window.removeEventListener('popstate', h); window.removeEventListener(EVT, h); };
  }, []);
  return p;
}

/** In-app link: a real anchor (so open-in-new-tab works) that routes without a reload on plain clicks. */
export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={go} {...rest} />;
}

/** Matches "/app/runs/:id" style patterns. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) out[a[i]!.slice(1)] = decodeURIComponent(b[i]!);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}
