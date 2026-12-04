import { translate as t, translateError, useLanguage } from '../localization/language';
import { Link, useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { signOut } from '../services/authService';

const statusMessages = {
  rejected:'Your account registration was not approved. Please contact the administrator for assistance.',
  suspended:'Your account has been suspended. Please contact the administrator.',
};
import { Panel } from '../components/Ui';

export default function Unauthorized() {
  useLanguage();
  const { profile, error, reloadProfile, user } = useAuth();
  const notify = useToast();
  const navigate = useNavigate();
  async function exit() {
    try { await signOut(); navigate('/login', { replace: true }); }
    catch (problem) { notify(problem.message, 'error'); }
  }
  return <main className="center-page"><Panel className="access-panel"><ShieldAlert size={35} /><h1>{t("Access unavailable")}</h1><p>{error ? translateError(error) : t((user && statusMessages[profile?.approval_status]) || 'Contact a bazaar administrator to review your access.')}</p><div className="actions">{profile?.active && <Link className="button primary" to="/">{t("Back to dashboard")}</Link>}{error && <button className="button primary" onClick={reloadProfile}>{t("Retry profile")}</button>}{user ? <button className="button secondary" onClick={exit}>{t("Sign out")}</button> : <Link className="button primary" to="/login">{t("Sign in")}</Link>}</div></Panel></main>;
}
