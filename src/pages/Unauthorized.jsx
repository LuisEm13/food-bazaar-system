import { translate as t, useLanguage } from '../localization/language';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { accountDestination, hasPagePermission, useAuth } from '../hooks/useAuth';
import { useProfileCheck } from '../hooks/useProfileCheck';
import { useToast } from '../hooks/useToast';
import { signOut } from '../services/authService';
import { Panel } from '../components/Ui';
import LoadingSpinner from '../components/LoadingSpinner';

export default function Unauthorized() {
  useLanguage();
  const { profile,status } = useAuth();
  const check = useProfileCheck();
  const { state } = useLocation();
  const notify = useToast();
  const navigate = useNavigate();
  async function exit() {
    try { await signOut(); navigate('/login', { replace: true }); }
    catch (problem) { notify(problem.message, 'error'); }
  }
  if (check.loading) return <main className="center-page"><LoadingSpinner /></main>;
  if (check.failed) return <Navigate replace to="/account-status" />;
  if (status !== 'approved' || hasPagePermission(profile,state?.permission)) return <Navigate replace to={accountDestination(status)} />;
  return <main className="center-page"><Panel className="access-panel">
    <ShieldAlert size={35} /><h1>{t("Access unavailable")}</h1>
    <p>{t("You do not have permission to open this page.")}</p>
    <div className="actions"><Link className="button primary" to="/">{t("Back to dashboard")}</Link>
      <button className="button secondary" onClick={exit}>{t("Sign out")}</button></div>
  </Panel></main>;
}
