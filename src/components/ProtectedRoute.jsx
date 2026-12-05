import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from './LoadingSpinner';

export default function ProtectedRoute({ admin = false, superAdmin = false }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <main className="center-page"><LoadingSpinner /></main>;
  if (!auth.user) return <Navigate replace to="/login" state={{ from: location.pathname + location.search }} />;
  if (auth.recovery) return <Navigate replace to="/reset-password" />;
  if (auth.profile?.approval_status === 'pending') return <Navigate replace to="/account-pending" />;
  if (!auth.profile?.active || (admin && auth.profile.role !== 'admin') || (superAdmin && !auth.profile.is_super_admin)) {
    return <Navigate replace to="/unauthorized" />;
  }
  return <Outlet />;
}
