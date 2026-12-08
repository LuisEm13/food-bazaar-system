import { translate as t, useLanguage } from '../localization/language';
import { CalendarDays, CircleUserRound, Menu } from 'lucide-react';
import { Link } from 'react-router-dom';
import FullscreenButton from './FullscreenButton';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useRealtimeStatus } from '../hooks/useRealtime';
import { dateOnly } from '../utils/formatDate';

export default function Navbar({ openNavigation, mobileOpen }) {
  useLanguage();
  const { profile } = useAuth();
  const { active } = useBazaar();
  const sync = useRealtimeStatus();
  return <header className="topbar"><div className="topbar-context"><button className="icon-button mobile-menu" aria-expanded={mobileOpen} aria-controls="app-sidebar" aria-label={t("Open navigation")} onClick={openNavigation}><Menu size={22} /></button><div className="topbar-date"><CalendarDays size={17} /> {dateOnly(new Date())}</div></div>
    <div className="topbar-right">
      {sync && <span className="realtime-status" data-connection={sync} role="status" aria-label={t("Data connection: ") + t(sync)}><i aria-hidden="true" />{t(sync)}</span>}
      {active && <Link className="live-badge" to="/bazaars" title={t('Active bazaar') + ' · ' + active.name}><span className="live-dot" /><span className="live-name">{active.name}</span></Link>}
      <FullscreenButton />
      <Link to="/settings" className="account-link" aria-label={t("Account settings")}><CircleUserRound size={24} /><div><strong>{profile.display_name}</strong><small>{t("Administrator")}</small></div></Link>
    </div>
  </header>;
}
