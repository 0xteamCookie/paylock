import { useEffect } from 'react';
import { Shell } from './app/Shell';
import { Landing } from './landing/Landing';
import { match, navigate, usePath } from './lib/router';
import { SessionProvider } from './lib/sessions';

export function App() {
  const path = usePath().split('?')[0]!;
  const old = match('/runs/:id', path);
  const isApp = path === '/app' || path.startsWith('/app/');
  useEffect(() => {
    // Notification links point at /runs/:id.
    if (old) navigate(`/app/runs/${old.id}`, true);
    else if (path === '/app' || path === '/app/') navigate('/app/runs', true);
  }, [old, path]);
  useEffect(() => { document.body.classList.toggle('isapp', isApp); }, [isApp]);
  return <SessionProvider>{isApp ? <Shell /> : <Landing />}</SessionProvider>;
}
