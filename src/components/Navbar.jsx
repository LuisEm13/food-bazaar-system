import { CalendarDays, CircleUserRound, Menu } from 'lucide-react';
import { Link } from 'react-router-dom';
import FullscreenButton from './FullscreenButton';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useRealtimeStatus } from '../hooks/useRealtime';
import { dateOnly } from '../utils/formatDate';

export default function Navbar({ openNavigation, mobileOpen }) {
  const { profile } = useAuth();
  const { active } = useBazaar();
  const sync = useRealtimeStatus();
  return <header className="topbar"><div className="topbar-context"><button className="icon-button mobile-menu" aria-expanded={mobileOpen} aria-controls="app-sidebar" aria-label="Open navigation" onClick={openNavigation}><Menu size={22} /></button><div className="topbar-date"><CalendarDays size={17} /> {dateOnly(new Date())}</div></div>
    <div className="topbar-right">
      {sync && <span className="realtime-status" data-connection={sync} role="status" aria-label={'Data connection: ' + sync}><i aria-hidden="true" />{sync}</span>}
      {active && <Link className="live-badge" to="/bazaars" title={active.name}><span className="live-dot" /><span className="live-name">{active.name}</span></Link>}
      <FullscreenButton />
      <Link to="/settings" className="account-link" aria-label="Account settings"><CircleUserRound size={24} /><div><strong>{profile.display_name}</strong><small>Administrator</small></div></Link>
    </div>
  </header>;
}
