import { createContext, useContext } from 'react';
export const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function accountStatus({ user, recovery, loading, profile }) {
  if (loading) return 'loading';
  if (!user) return 'signed-out';
  if (recovery) return 'recovery';
  if (!user.email_confirmed_at && !user.confirmed_at) return 'unverified';
  if (profile?.active && profile.approval_status === 'approved') return 'approved';
  if (['pending','rejected','suspended'].includes(profile?.approval_status)) return profile.approval_status;
  return 'unavailable';
}

export function accountDestination(status) {
  if (status === 'signed-out') return '/login';
  if (status === 'recovery') return '/reset-password';
  if (status === 'approved') return '/';
  return status === 'pending' ? '/account-pending' : '/account-status';
}

export function hasPagePermission(profile, permission) {
  if (permission === 'superAdmin') return profile.is_super_admin;
  if (permission === 'admin') return profile.role === 'admin';
  return true;
}
