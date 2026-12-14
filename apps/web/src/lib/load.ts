import { useCallback, useEffect, useRef, useState } from 'react';
import { errText } from './errors';

const EVT = 'paylock:changed';

/** Tells every loader that server data may have changed (after an approval, a new run, a settings save). */
export function changed(): void {
  window.dispatchEvent(new Event(EVT));
}

export interface Loaded<T> { data: T | undefined; error: string | null; loading: boolean; reload(): void }

/** Loads data, reloads on `changed()` and, if asked, on an interval. Keeps the last data while reloading. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], pollMs?: number): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(() => {
    const n = ++seq.current;
    setLoading(true);
    run().then((d) => { if (n === seq.current) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (n === seq.current) setError(errText(e)); })
      .finally(() => { if (n === seq.current) setLoading(false); });
  }, [run]);
  useEffect(() => {
    reload();
    window.addEventListener(EVT, reload);
    const t = pollMs ? setInterval(reload, pollMs) : undefined;
    return () => { window.removeEventListener(EVT, reload); if (t) clearInterval(t); };
  }, [reload, pollMs]);
  return { data, error, loading, reload };
}
