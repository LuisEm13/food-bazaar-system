import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from './useAuth';

export function useProfileCheck() {
  const { user, status, error, generation, reloadProfile } = useAuth();
  const { key } = useLocation();
  const [attempt,setAttempt] = useState(0);
  const [result,setResult] = useState(null);
  const checking = Boolean(user) && status !== 'recovery' && status !== 'loading';
  const checkKey = checking ? [key,generation,attempt].join(':') : null;
  useEffect(() => {
    if (!checkKey) return;
    let active = true;
    Promise.resolve().then(reloadProfile).then((ok) => {
      if (active) setResult({key:checkKey,ok});
    });
    return () => { active = false; };
  },[checkKey,reloadProfile]);
  return {
    loading: status === 'loading' || Boolean(checkKey && result?.key !== checkKey),
    failed: Boolean(error && checkKey && result?.key === checkKey && result.ok === false),
    retry: () => setAttempt((previous) => previous+1),
  };
}
