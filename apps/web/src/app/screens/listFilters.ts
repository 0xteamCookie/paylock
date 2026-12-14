import { useEffect, useRef, useState } from 'react';
import { useUrlState } from '../../components';

/** A search box value kept in the URL (`?q=`), written 300 ms after typing stops. */
export function useUrlSearch(): [string, (v: string) => void, string] {
  const [urlQ, setUrlQ] = useUrlState('q');
  const [text, setText] = useState(urlQ ?? '');
  const sent = useRef(urlQ ?? '');
  useEffect(() => {
    if ((urlQ ?? '') !== sent.current) { sent.current = urlQ ?? ''; setText(urlQ ?? ''); }
  }, [urlQ]);
  useEffect(() => {
    const t = text.trim();
    if (t === sent.current) return;
    const id = setTimeout(() => { sent.current = t; setUrlQ(t || null); }, 300);
    return () => clearTimeout(id);
  }, [text, setUrlQ]);
  return [text, setText, (urlQ ?? '').trim()];
}
