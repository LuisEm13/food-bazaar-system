import { translate as t, translateError, useLanguage } from '../localization/language';
import { useState } from 'react';
import { Clock, Mail, ShieldAlert } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { accountDestination, useAuth } from '../hooks/useAuth';
import { useProfileCheck } from '../hooks/useProfileCheck';
import { signOut } from '../services/authService';
import AuthCard from '../components/AuthCard';
import LoadingSpinner from '../components/LoadingSpinner';
import { Status } from '../components/Ui';

const accountMessages = {
  pending:['Account Pending Approval','Your account is registered and is waiting for approval from the KKC Food Bazaar administrator.',Clock],
  unverified:['Verify your email','Open the verification link in your email to continue.',Mail],
  rejected:['Registration Rejected','Your account registration was not approved. Please contact the administrator for assistance.',ShieldAlert],
  suspended:['Account Suspended','Your account has been suspended. Please contact the administrator.',ShieldAlert],
  unavailable:['Account status unavailable','The account profile could not be loaded. Try again.',ShieldAlert],
};

export default function AccountPending() {
  useLanguage();
  const { user,status,error:profileError } = useAuth();
  const check = useProfileCheck();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [error,setError] = useState('');
  const [leaving,setLeaving] = useState(false);
  const registered = !user && Boolean(state?.registeredEmail);

  async function backToLogin() {
    setLeaving(true);
    try {
      await signOut({ scope:'local' });
      navigate('/login',{ replace:true });
    } catch {
      setError('Could not sign out. Please try again.');
      setLeaving(false);
    }
  }

  if (check.loading) return <main className="center-page"><LoadingSpinner /></main>;
  if (!check.failed && (status === 'approved' || status === 'recovery' || (status === 'signed-out' && !registered))) {
    return <Navigate replace to={accountDestination(status)} />;
  }
  const current = check.failed ? 'unavailable' : registered ? 'unverified' : status;
  const [title,description,Icon] = accountMessages[current];
  const email = user?.email ?? state?.registeredEmail;
  return <AuthCard title={t(title)} icon={Icon}>
    <p className="auth-description">{t(description)}</p>
    {email && <p className="registration-account-email">{email}</p>}
    {current === 'unverified' && email && <Link className="text-button" to="/sign-up" state={{ pendingVerificationEmail:email }}>{t("Resend verification email")}</Link>}
    {current === 'pending' && <>
      <div><Status value="Pending" /></div>
      <p>{t("When the administrator approves your account, you will automatically go to the Dashboard.")}</p>
      <p className="notice" role="status"><Clock size={16} aria-hidden="true" />{t("Checking approval status…")}</p>
    </>}
    {current === 'unavailable' && <>
      {profileError && <p className="notice error" role="alert">{translateError(profileError)}</p>}
      <button className="button primary" onClick={check.retry}>{t("Retry profile")}</button>
    </>}
    {error && <p className="notice error" role="alert">{translateError(error)}</p>}
    {user
      ? <button type="button" className="button secondary" onClick={backToLogin} disabled={leaving}>{t("Sign out")}</button>
      : <Link className="button secondary" to="/login" replace>{t("Back to Login")}</Link>}
  </AuthCard>;
}
