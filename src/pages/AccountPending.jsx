import { useState } from 'react';
import { Clock } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { signOut } from '../services/authService';
import AuthCard from '../components/AuthCard';

export default function AccountPending() {
  const { user, profile } = useAuth();
  const { state } = useLocation();
  const navigate = useNavigate();
  const [error,setError] = useState('');
  const [leaving,setLeaving] = useState(false);
  const authenticatedPending = user && profile?.approval_status === 'pending';
  const email = state?.registeredEmail ?? (authenticatedPending ? user.email : null);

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

  return <AuthCard title="Account Pending Approval" icon={Clock}>
    <p className="auth-description">{authenticatedPending
      ? 'Your account is still awaiting administrator approval. Please wait for your approval notification.'
      : 'Your registration was successful! Your account is currently awaiting administrator approval. You will receive an email once your account has been approved.'}</p>
    {email && <p className="registration-account-email">{email}</p>}
    {state?.registeredEmail && !user && <p className="muted">Please verify your email address while you wait. <Link className="text-button" to="/sign-up" state={{ pendingVerificationEmail:email }}>Resend verification email</Link></p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {authenticatedPending
      ? <button type="button" className="button secondary" onClick={backToLogin} disabled={leaving}>Back to Login</button>
      : <Link className="button secondary" to="/login" replace>Back to Login</Link>}
  </AuthCard>;
}
