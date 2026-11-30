import { useEffect, useRef } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { BookOpen, Boxes, ChartNoAxesColumnIncreasing, ChevronLeft, CreditCard, HandCoins, LayoutDashboard, LogOut, ReceiptText, Settings, ShoppingBag, Users, Wallet, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useToast } from '../hooks/useToast';
import { signOut } from '../services/authService';
import logo from '../assets/LOGO.png';

const links = [
  ['/', 'Dashboard', LayoutDashboard], ['/orders/new', 'New Order', ShoppingBag], ['/transactions', 'Transactions', ReceiptText],
  ['/customers', 'Customers', Users], ['/products', 'Products & Inventory', Boxes], ['/capital', 'Capital / Puhunan', HandCoins, true],
  ['/expenses', 'Expenses', Wallet, true], ['/payments', 'Payments & Unpaid Orders', CreditCard],
  ['/bazaars', 'Bazaar History', BookOpen], ['/reports', 'Sales & Financial Reports', ChartNoAxesColumnIncreasing, true], ['/settings', 'Settings', Settings],
];

export default function Sidebar({ collapsed, toggle, mobileOpen, close }) {
  const closeButton = useRef(null);
  useEffect(() => {
    if (!mobileOpen) return;
    closeButton.current?.focus();
    const handleKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [mobileOpen, close]);
  const { settings } = useBazaar();
  const { profile } = useAuth();
  const notify = useToast();
  const navigate = useNavigate();
  async function logout() {
    try { await signOut(); navigate('/login', { replace: true }); }
    catch (error) { notify(error.message, 'error'); }
  }
  return <><button type="button" className={'mobile-backdrop ' + (mobileOpen ? 'visible' : '')} onClick={close} aria-label="Close navigation" tabIndex={mobileOpen ? 0 : -1} />
    <aside id="app-sidebar" className={'sidebar ' + (collapsed ? 'collapsed ' : '') + (mobileOpen ? 'mobile-open' : '')}>
      <div className="sidebar-brand">
        <NavLink to="/" onClick={close} className="brand" title={settings?.system_name || 'KKC Food Bazaar'}><span className="brand-mark"><img src={logo} alt="" /></span><span className="brand-copy"><strong>{settings?.system_name || 'KKC Food Bazaar'}</strong><small>Management system</small></span></NavLink>
        <button className="sidebar-toggle" onClick={toggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><ChevronLeft size={16} /></button>
        <button ref={closeButton} className="mobile-close icon-button" onClick={close} aria-label="Close navigation"><X size={20} /></button>
      </div>
      <nav aria-label="Main navigation">{links.filter(([, , , restricted]) => !restricted || profile.role === 'admin').map(([to, label, Icon]) => (
        <NavLink end={to === '/'} to={to} key={to} onClick={close} title={label}><Icon size={19} /><span>{label}</span></NavLink>
      ))}</nav>
      <div className="sidebar-footer"><button onClick={logout} title="Logout"><LogOut size={19} /><span>Logout</span></button></div>
    </aside></>;
}
