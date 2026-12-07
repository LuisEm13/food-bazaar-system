import { translate as t, translateError, useLanguage } from '../localization/language';
import { useCallback, useRef, useState } from 'react';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AuthCard from '../components/AuthCard';
import LoadingSpinner from '../components/LoadingSpinner';
import { Details, Field, Load } from '../components/Ui';
import { useAuth } from '../hooks/useAuth';
import { useData } from '../hooks/useData';
import { manageRegistration, reviewRegistration } from '../services/registrationService';
import { dateTime } from '../utils/formatDate';

export default function AccountApproval() {
  useLanguage();
  const auth = useAuth();
  const { pathname, hash, state } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(hash.slice(1));
  const action = params.get('action');
  const token = params.get('token');
  const rejected = action === 'reject';
  const choosing = action === 'review';
  const validLink = ['review','approve','reject'].includes(action) && /^[a-f0-9]{64}$/.test(token ?? '');
  const authorized = Boolean(auth.status === 'approved' && auth.profile.is_super_admin);
  const load = useCallback(() => authorized && validLink ? reviewRegistration(token) : Promise.resolve(null),
    [authorized,validLink,token]);
  const query = useData(load);
  const lock = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const completed = state?.completed;
  const title = completed ? (completed === 'reject' ? 'Registration Rejected' : 'Account Approved')
    : choosing ? 'Review Account' : rejected ? 'Reject Registration' : 'Approve Account';

  async function confirm(event) {
    event.preventDefault();
    if (lock.current || choosing) return;
    const form = new FormData(event.currentTarget);
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await manageRegistration(action,{ token, reason:rejected ? form.get('reason') : null });
      navigate('/account-approval',{ replace:true, state:{ completed:action } });
    } catch (problem) {
      setError(problem.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <AuthCard title={t(title)} icon={completed ? CheckCircle2 : ShieldCheck}>
    {auth.loading ? <LoadingSpinner /> : completed && authorized ? <>
      <p className="notice success" role="status">{t("Your decision was saved. A notification email has been queued.")}</p>
      <Link className="button secondary" to="/users">{t("Go to User Management")}</Link>
    </> : !validLink ? <>
      <p className="notice error">{t("This approval link is invalid. Request a fresh link from User Management.")}</p>
      <Link className="button secondary" to={authorized ? '/users' : '/login'}>{t("Continue")}</Link>
    </> : !auth.user ? <>
      <p className="auth-description">{t("Sign in with your super administrator account to review this registration.")}</p>
      <Link className="button primary" to="/login" state={{ from:pathname + hash }}>{t("Sign in to continue")}</Link>
    </> : !authorized ? <>
      <p className="notice error" role="alert">{t("Only an authorized super administrator can review this registration.")}</p>
      <Link className="button secondary" to="/unauthorized" state={{permission:'superAdmin'}}>{t("Account access")}</Link>
    </> : <Load query={query}>{(person) => <form className="auth-form" onSubmit={confirm}>
      <Details entries={[[ 'Registered name',person.name ],[ 'Email',person.email ],[ 'Registered',dateTime(person.registered_at) ]]} />
      {rejected && <Field label={t("Rejection reason (optional)")}><textarea name="reason" maxLength={500} rows={3} /></Field>}
      {error && <p className="notice error" role="alert">{translateError(error)}</p>}
      {choosing ? <div className="actions wrap">
        <Link className="button primary" to={'#'+new URLSearchParams({action:'approve',token})}>{t("Approve Account")}</Link>
        <Link className="button danger" to={'#'+new URLSearchParams({action:'reject',token})}>{t("Reject Registration")}</Link>
      </div> : <button className={rejected ? 'button danger' : 'button primary'} disabled={busy}>
        {busy ? t("Saving…") : rejected ? t("Confirm Rejection") : t("Confirm Approval")}
      </button>}
      <Link className="button secondary" to="/users">{t("Cancel")}</Link>
    </form>}</Load>}
  </AuthCard>;
}
