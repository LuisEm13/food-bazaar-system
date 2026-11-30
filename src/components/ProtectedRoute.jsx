import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from './LoadingSpinner';

export default function ProtectedRoute({ admin = false }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <main className="center-page"><LoadingSpinner /></main>;
  if (!auth.user) return <Navigate replace to="/login" state={{ from: location.pathname }} />;
  if (auth.recovery) return <Navigate replace to="/reset-password" />;
  if (!auth.profile?.active || (admin && auth.profile.role !== 'admin')) return <Navigate replace to="/unauthorized" />;
  return <Outlet />;
}
