import { useCallback, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Navbar from './Navbar';
import BazaarProvider from '../hooks/BazaarProvider';
import { useAuth } from '../hooks/useAuth';
import FundsTracker from './FundsTracker';

const fundsPages = new Set(['/products','/orders/new','/payments','/bazaars','/reports','/transactions']);

export default function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const close = useCallback(() => setMobileOpen(false), []);
  const { pathname } = useLocation();
  const { profile } = useAuth();
  return <BazaarProvider><div className={'app-layout ' + (collapsed ? 'is-collapsed' : '')}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <Sidebar collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} mobileOpen={mobileOpen} close={close} />
    <div className="workspace" inert={mobileOpen || undefined}><Navbar openNavigation={() => setMobileOpen(!mobileOpen)} mobileOpen={mobileOpen} /><main id="main-content" className="main">{profile.role === 'admin' && fundsPages.has(pathname) && <FundsTracker key={pathname} />}<Outlet /></main></div>
  </div></BazaarProvider>;
}
