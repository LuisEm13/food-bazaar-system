import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { AuthContext } from './useAuth';
import { profileFor } from '../services/authService';

export default function AuthProvider({ children }) {
  const [sessionState, setSessionState] = useState({ user: null, loading: true, recovery: false });
  const [profileState, setProfileState] = useState({ id: null, profile: null, error: '' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSessionState((old) => ({ user: session?.user || null, loading: false, recovery: !!session && (event === 'PASSWORD_RECOVERY' || old.recovery) }));
    });
    return () => subscription.unsubscribe();
  }, []);
  const id = sessionState.user?.id;
  useEffect(() => {
    if (!id) return;
    let keep = true;
    profileFor(id).then(
      (profile) => { if (keep) setProfileState({ id, profile, error: '' }); },
      (error) => { if (keep) setProfileState({ id, profile: null, error: error.message }); }
    );
    return () => { keep = false; };
  }, [id, revision, sessionState.user]);
  const matches = id === profileState.id;
  return <AuthContext.Provider value={{
    ...sessionState,
    loading: sessionState.loading || Boolean(id && !matches),
    profile: matches ? profileState.profile : null,
    error: matches ? profileState.error : '',
    clearRecovery: () => setSessionState((old) => ({ ...old, recovery: false })),
    reloadProfile: () => setRevision((old) => old + 1),
  }}>{children}</AuthContext.Provider>;
}
