import { useCallback, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import Navbar from './Navbar';
import BazaarProvider from '../hooks/BazaarProvider';

export default function Layout() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const close = useCallback(() => setMobileOpen(false), []);
  return <BazaarProvider><div className={'app-layout ' + (collapsed ? 'is-collapsed' : '')}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <Sidebar collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} mobileOpen={mobileOpen} close={close} />
    <div className="workspace" inert={mobileOpen || undefined}><Navbar openNavigation={() => setMobileOpen(!mobileOpen)} mobileOpen={mobileOpen} /><main id="main-content" className="main"><Outlet /></main></div>
  </div></BazaarProvider>;
}
