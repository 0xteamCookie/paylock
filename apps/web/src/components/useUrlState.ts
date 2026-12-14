/**
 * useUrlState: one query parameter as React state, so panels and tabs can be deep-linked.
 *   const [row, setRow] = useUrlState('row');          // ?row=6 -> '6'
 *   <Drawer open={row !== null} onClose={() => setRow(null)} ...>
 *   setRow('7') replaces the history entry; setRow('7', { push: true }) adds one so Back closes the panel.
 */
import { useCallback } from 'react';
import { usePath } from '../lib/router';

export function useUrlState(param: string): [string | null, (v: string | null, o?: { push?: boolean }) => void] {
  const path = usePath();
  const value = new URLSearchParams(path.split('?')[1] ?? '').get(param);
  const set = useCallback((v: string | null, o: { push?: boolean } = {}) => {
    const q = new URLSearchParams(location.search);
    if (v === null) q.delete(param); else q.set(param, v);
    const s = q.toString();
    const url = `${location.pathname}${s ? `?${s}` : ''}${location.hash}`;
    if (o.push) history.pushState(null, '', url); else history.replaceState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, [param]);
  return [value, set];
}
