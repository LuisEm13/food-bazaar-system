import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { subscribeToAuth } from '../lib/supabase';
import { accountStatus, AuthContext } from './useAuth';
import { profileFor } from '../services/authService';
import { clearSignedImages } from '../services/api';
import { clearUserDrafts } from './useDraft';

export default function AuthProvider({ children }) {
  const [sessionState, setSessionState] = useState({ user:null, loading:true, recovery:false, generation:0 });
  const [profileState, setProfileState] = useState({ generation:-1, profile:null, error:'' });
  const refresh = useRef(null);
  const reloadProfile = useCallback(() => refresh.current?.(),[]);
  const cacheUser = useRef(null);
  const lastProfile = useRef(null);
  const { pathname } = useLocation();
  const monitorProfile = !['/check-balance','/forgot-password','/reset-password'].includes(pathname);
  useEffect(() => subscribeToAuth((event, session) => {
    const userId = session?.user.id ?? null;
    if (cacheUser.current !== userId) {
      if (cacheUser.current) clearUserDrafts(cacheUser.current);
      cacheUser.current = userId;
      clearSignedImages();
    }
    setSessionState((old) => event === 'TOKEN_REFRESHED' && userId && old.user?.id === userId &&
      old.user.email_confirmed_at === session.user.email_confirmed_at && old.user.confirmed_at === session.user.confirmed_at &&
      old.user.email === session.user.email ? old : ({
      user:session?.user ?? null,loading:false,
      recovery:Boolean(session) && (event === 'PASSWORD_RECOVERY' || (old.user?.id === userId && old.recovery)),
      generation:old.generation + (old.user?.id === session?.user.id ? 0 : 1),
    }));
  }), []);
  const id = sessionState.user?.id;
  const { generation, recovery } = sessionState;
  useEffect(() => {
    if (!id || recovery || !monitorProfile) return;
    let disposed = false;
    let request;
    let inFlight;
    let lastChecked = 0;
    // Pending accounts cannot join the existing members-only Realtime channel.
    let delay = 6000;
    let timer;
    function schedule() {
      window.clearTimeout(timer);
      if (disposed || document.hidden || !navigator.onLine) return;
      timer = window.setTimeout(check,delay);
    }
    function check() {
      if (inFlight) return inFlight;
      window.clearTimeout(timer);
      request = new AbortController();
      const timeout = window.setTimeout(() => request.abort(),10000);
      inFlight = profileFor(id,request.signal).then((profile) => {
        if (disposed) return;
        const previous = lastProfile.current;
        if (previous?.id === id && previous.profile?.approval_status === 'approved' && previous.profile.active &&
          (!profile?.active || profile.approval_status !== 'approved' || previous.profile.role !== profile.role ||
            previous.profile.is_super_admin !== profile.is_super_admin)) {
          clearUserDrafts(id);
        }
        lastProfile.current = { id,profile };
        delay = profile?.approval_status === 'pending' ? 6000 : 45000;
        setProfileState({generation,profile,error:''});
        return true;
      }).catch((error) => {
        if (disposed) return;
        delay = Math.min(Math.max(delay * 2,12000),45000);
        setProfileState((old) => ({generation,profile:old.generation === generation ? old.profile : null,error:error.message}));
        return false;
      }).finally(() => {
        window.clearTimeout(timeout);
        lastChecked = Date.now();
        inFlight = null;
        schedule();
      });
      return inFlight;
    }
    function onWake(event) {
      if (document.hidden || !navigator.onLine) return window.clearTimeout(timer);
      if (event.type === 'online' || Date.now()-lastChecked >= delay) check();
      else schedule();
    }
    refresh.current = check;
    check();
    window.addEventListener('focus',onWake);
    window.addEventListener('online',onWake);
    document.addEventListener('visibilitychange',onWake);
    return () => {
      disposed = true;
      request?.abort();
      window.clearTimeout(timer);
      refresh.current = null;
      window.removeEventListener('focus',onWake);
      window.removeEventListener('online',onWake);
      document.removeEventListener('visibilitychange',onWake);
    };
  },[id,generation,recovery,monitorProfile]);
  const matches = Boolean(id && generation === profileState.generation);
  const current = {
    ...sessionState,
    loading: sessionState.loading || Boolean(id && !recovery && monitorProfile && !matches),
    profile: matches ? profileState.profile : null,
    error: matches ? profileState.error : '',
  };
  return <AuthContext.Provider value={{
    ...current,status:accountStatus(current),reloadProfile,
    clearRecovery: () => setSessionState((old) => ({ ...old, recovery: false })),
  }}>{children}</AuthContext.Provider>;
}
