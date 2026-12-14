import { lazy, Suspense, useEffect } from 'react';
import { ConfirmProvider, ToastProvider } from './components';
import { Shell } from './app/Shell';
import { SignIn } from './app/SignIn';
import { api } from './lib/api';
import { useLoad } from './lib/load';
import { Landing } from './landing/Landing';
import { match, navigate, usePath } from './lib/router';
import { SessionProvider } from './lib/sessions';

// Dev-only component gallery at /app/_ui; the import is dropped from production builds.
const Gallery = import.meta.env.DEV ? lazy(() => import('./components/Gallery')) : null;

/** The app needs a session. Without one, or without an invite, the person sees the sign-in page instead. */
function Gate() {
  const me = useLoad(() => api.me(), []);
  if (me.error && /Sign in to continue|invite/i.test(me.error)) return <SignIn {...(/invite/i.test(me.error) ? { notice: 'Ask your workspace owner for an invite.' } : {})} />;
  if (me.error && !me.data) return <main className="signin"><div className="banner" role="alert"><b>Paylock cannot reach its server.</b> Nothing is lost. <button className="b" onClick={me.reload}>Try again</button></div></main>;
  if (!me.data) return <main className="signin" aria-busy="true" aria-label="Loading" />;
  return <Shell />;
}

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
  return (
    <SessionProvider>
      <ToastProvider>
        <ConfirmProvider>
          {Gallery && path === '/app/_ui' ? <Suspense fallback={null}><Gallery /></Suspense> : isApp ? <Gate /> : <Landing />}
        </ConfirmProvider>
      </ToastProvider>
    </SessionProvider>
  );
}
