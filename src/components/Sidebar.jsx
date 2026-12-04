import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { BookOpen, Boxes, ChartNoAxesColumnIncreasing, ChevronLeft, CreditCard, Wallet, LayoutDashboard, LogOut, ReceiptText, Settings, ShoppingBag, Users, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { signOut } from '../services/authService';
import { pendingRegistrationCount, registrationChanged } from '../services/registrationService';
import logo from '../assets/branding/logo.webp';
import { FormDialog } from './Ui';

const links = [
  ['/', 'Dashboard', LayoutDashboard], ['/orders/new', 'New Order', ShoppingBag], ['/transactions', 'Transactions', ReceiptText],
  ['/customers', 'Customers', Users], ['/products', 'Products & Inventory', Boxes], ['/finance', 'Capital & Expenses', Wallet, true],
  ['/payments', 'Payments & Unpaid Orders', CreditCard],
  ['/bazaars', 'Bazaar History', BookOpen], ['/reports', 'Sales & Financial Reports', ChartNoAxesColumnIncreasing, true],
  ['/users', 'User Management', Users, 'super'], ['/settings', 'Settings', Settings],
];

export default function Sidebar({ collapsed, toggle, mobileOpen, close }) {
  useLanguage();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const closeButton = useRef(null);
  useEffect(() => {
    if (!mobileOpen || logoutOpen) return;
    closeButton.current?.focus();
    const handleKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [mobileOpen, logoutOpen, close]);
  const { settings } = useBazaar();
  const { profile } = useAuth();
  const superAdmin = profile.is_super_admin === true;
  const loadPending = useCallback(() => superAdmin ? pendingRegistrationCount() : Promise.resolve(0),[superAdmin]);
  const { data:pending, reload:reloadPending } = useData(loadPending);
  useEffect(() => {
    if (!superAdmin) return;
    const timer = window.setInterval(reloadPending,60_000);
    window.addEventListener(registrationChanged,reloadPending);
    return () => { window.clearInterval(timer); window.removeEventListener(registrationChanged,reloadPending); };
  },[superAdmin,reloadPending]);
  const navigate = useNavigate();
  async function logout() {
    await signOut();
    navigate('/login', { replace:true });
  }
  return <><button type="button" className={'mobile-backdrop ' + (mobileOpen ? 'visible' : '')} onClick={close} aria-label={t("Close navigation")} tabIndex={mobileOpen ? 0 : -1} />
    <aside id="app-sidebar" className={'sidebar ' + (collapsed ? 'collapsed ' : '') + (mobileOpen ? 'mobile-open' : '')}>
      <div className="sidebar-brand">
        <NavLink to="/" onClick={close} className="brand" title={settings?.system_name || 'KKC Food Bazaar'}><span className="brand-mark"><img src={logo} width="400" height="267" alt="" /></span><span className="brand-copy"><strong>{settings?.system_name || 'KKC Food Bazaar'}</strong><small>{t("Management system")}</small></span></NavLink>
        <button className="sidebar-toggle" onClick={toggle} aria-label={collapsed ? t("Expand sidebar") : t("Collapse sidebar")}><ChevronLeft size={16} /></button>
        <button ref={closeButton} className="mobile-close icon-button" onClick={close} aria-label={t("Close navigation")}><X size={20} /></button>
      </div>
      <nav aria-label={t("Main navigation")}>{links.filter(([, , , restricted]) => restricted === 'super' ? superAdmin : !restricted || profile.role === 'admin').map(([to, label, Icon]) => {
        const showCount = to === '/users' && pending > 0;
        const name = t(label);
        const title = showCount ? name + ' (' + t('{count} pending',{ count:pending }) + ')' : name;
        return <NavLink end={to === '/'} to={to} key={to} onClick={close} title={title} aria-label={title}>
          <Icon size={19} /><span>{name}</span>{showCount && <span className="sidebar-pending">{pending}</span>}
        </NavLink>;
      })}</nav>
      <div className="sidebar-footer"><button type="button" onClick={() => setLogoutOpen(true)} title={t("Logout")}><LogOut size={19} /><span>{t("Logout")}</span></button></div>
    </aside>
    {logoutOpen && <FormDialog title={t('Logout')} submit="Logout" pendingLabel="Please wait…" onClose={() => setLogoutOpen(false)} onSubmit={logout}>
      <p className="full">{t('Are you sure you want to logout?')}</p>
    </FormDialog>}
  </>;
}
