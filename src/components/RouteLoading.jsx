import { Suspense, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from './LoadingSpinner';

function StartupReady({ contentSelector }) {
  const { loading } = useAuth();
  const { key } = useLocation();
  useEffect(() => {
    // A redirect renders no page content until its destination commits.
    if (!loading && document.getElementById('startup-splash') && document.querySelector(contentSelector)) {
      window.dispatchEvent(new Event('kkc:startup-ready'));
    }
  }, [loading, key, contentSelector]);
  return null;
}

export default function RouteLoading({ children, withinLayout = false }) {
  const spinner = <LoadingSpinner label="Loading page" />;
  return <Suspense fallback={withinLayout ? spinner : <main className="center-page">{spinner}</main>}>
    {children}
    <StartupReady contentSelector={withinLayout ? '#main-content > *' : '#root main'} />
  </Suspense>;
}
