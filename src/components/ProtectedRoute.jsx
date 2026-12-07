import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { accountDestination, hasPagePermission, useAuth } from '../hooks/useAuth';
import LoadingSpinner from './LoadingSpinner';

export default function ProtectedRoute({ admin = false, superAdmin = false }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.status === 'loading') return <main className="center-page"><LoadingSpinner /></main>;
  if (auth.status === 'signed-out') return <Navigate replace to="/login" state={{ from: location.pathname + location.search }} />;
  if (auth.status !== 'approved') return <Navigate replace to={accountDestination(auth.status)} />;
  const permission = superAdmin ? 'superAdmin' : admin ? 'admin' : null;
  if (!hasPagePermission(auth.profile,permission)) return <Navigate replace to="/unauthorized" state={{permission}} />;
  return <Outlet />;
}
