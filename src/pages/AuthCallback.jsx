import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from '../components/LoadingSpinner';

export default function AuthCallback() {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <main className="center-page"><LoadingSpinner /></main>;
  const params = [new URLSearchParams(location.search), new URLSearchParams(location.hash.slice(1))];
  if (params.some((values) => values.has('error') || values.has('error_code') || values.has('error_description'))) {
    return <Navigate replace to="/login" state={{ signupError: 'This verification link is invalid or expired. Request a new link from the sign-in page.' }} />;
  }
  if (auth.recovery) return <Navigate replace to="/reset-password" />;
  if (auth.user && auth.profile?.active) return <Navigate replace to="/" />;
  if (auth.user) return <Navigate replace to="/unauthorized" />;
  return <Navigate replace to="/login" state={{ signupMessage: 'Sign in to continue. If your email still needs verification, request a new link below.' }} />;
}
