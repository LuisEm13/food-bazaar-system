import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { signupConfirmationFragment } from '../lib/supabase';
import LoadingSpinner from '../components/LoadingSpinner';

export default function AuthCallback() {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <main className="center-page"><LoadingSpinner /></main>;
  const signupConfirmation = location.hash === signupConfirmationFragment;
  const query = new URLSearchParams(location.search);
  const params = [query, new URLSearchParams(location.hash.slice(1))];
  if (params.some((values) => values.has('error') || values.has('error_code') || values.has('error_description'))) {
    if (signupConfirmation) {
      return <Navigate replace to="/sign-up" state={{ signupError: 'This verification link is invalid or expired. Request a new link to continue.' }} />;
    }
    return <Navigate replace to="/login" state={{ signupError: 'This verification link is invalid or expired. Open Sign up for a new link.' }} />;
  }
  if (signupConfirmation) {
    return query.get('code')
      ? <Navigate replace to="/login" state={{ signupMessage: 'Email verified. You can access the system after an administrator approves your registration.' }} />
      : <Navigate replace to="/sign-up" state={{ signupError: 'Open the verification link from your email to continue.' }} />;
  }
  if (auth.recovery) return <Navigate replace to="/reset-password" />;
  if (auth.profile?.approval_status === 'pending') return <Navigate replace to="/account-pending" />;
  if (auth.user && auth.profile?.active) return <Navigate replace to="/" />;
  if (auth.user) return <Navigate replace to="/unauthorized" />;
  return <Navigate replace to="/login" state={{ signupMessage: 'Sign in to continue. If you still need to verify your email, open the link in your inbox.' }} />;
}
