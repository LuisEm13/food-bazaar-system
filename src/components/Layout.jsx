import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Navbar from './Navbar';
import ErrorBoundary from './ErrorBoundary';
import RouteLoading from './RouteLoading';
import BazaarProvider from '../hooks/BazaarProvider';
import RealtimeProvider from '../hooks/RealtimeProvider';
import { useAuth } from '../hooks/useAuth';

export default function Layout() {
  useLanguage();
  const { user,profile } = useAuth();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const close = useCallback(() => setMobileOpen(false), []);
  return <RealtimeProvider key={user.id + ':' + profile.role} admin={profile.role === 'admin'}><BazaarProvider><div className={'app-layout ' + (collapsed ? 'is-collapsed' : '')}>
    <a className="skip-link" href="#main-content">{t("Skip to content")}</a>
    <Sidebar collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} mobileOpen={mobileOpen} close={close} />
    <div className="workspace" inert={mobileOpen || undefined}>
      <Navbar openNavigation={() => setMobileOpen(!mobileOpen)} mobileOpen={mobileOpen} />
      <main id="main-content" className="main">
        <ErrorBoundary key={pathname} page>
          <RouteLoading withinLayout><Outlet /></RouteLoading>
        </ErrorBoundary>
      </main>
    </div>
  </div></BazaarProvider></RealtimeProvider>;
}
