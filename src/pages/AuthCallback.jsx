import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from '../components/LoadingSpinner';

export default function AuthCallback() {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <main className="center-page"><LoadingSpinner /></main>;
  if (auth.user && auth.profile?.active && auth.profile.role === 'admin') return <Navigate replace to="/" />;
  if (auth.user) return <Navigate replace to="/unauthorized" />;
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const error = query.get('error_description') || fragment.get('error_description');
  return <Navigate replace to="/login" state={{ signupMessage: error ? 'The verification link could not be used. Request a new verification email.' : 'Email verification complete. Sign in to continue.' }} />;
}
