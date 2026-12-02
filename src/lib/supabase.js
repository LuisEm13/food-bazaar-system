import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const authKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
const tabKeyMarker = authKey + '-tab-client';
export const signupConfirmationFragment = '#signup-confirmation';
export const appUrl = (path) => new URL(path, new URL(import.meta.env.BASE_URL, window.location.origin)).href;

function browserStorage(name) {
  try {
    const storage = window[name];
    const probe = tabKeyMarker + '-probe';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    const memory = new Map();
    return {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: (key) => { memory.delete(key); },
    };
  }
}

const browserStore = browserStorage('localStorage');
const tabStore = browserStorage('sessionStorage');

function createSessionClient(tabKey, detectSessionInUrl = true) {
  let storage = browserStore;
  if (tabKey) {
    // Email links can open in another tab. Share PKCE verifiers while the
    // session and its auth notification channel stay local to this tab.
    const isVerifier = (key) => key.endsWith('-code-verifier');
    const storeFor = (key) => isVerifier(key) ? browserStore : tabStore;
    const keyFor = (key) => isVerifier(key) ? authKey + key.slice(tabKey.length) : key;
    storage = {
      getItem: (key) => storeFor(key).getItem(keyFor(key)),
      setItem: (key, value) => storeFor(key).setItem(keyFor(key), value),
      removeItem: (key) => storeFor(key).removeItem(keyFor(key)),
    };
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl, flowType: 'pkce', storageKey:tabKey ?? authKey, storage },
  });
}

let tabKey = tabStore.getItem(tabKeyMarker);
const signupConfirmation = window.location.pathname.replace(/\/$/,'') === new URL(appUrl('auth/callback')).pathname &&
  window.location.hash === signupConfirmationFragment;
// Supabase verifies the address before redirecting. Leave sign-in to the user.
export let supabase = createSessionClient(tabKey, !signupConfirmation);
const clientListeners = new Set();

export function subscribeToAuth(callback) {
  let subscription;
  function subscribe() {
    subscription?.unsubscribe();
    subscription = supabase.auth.onAuthStateChange(callback).data.subscription;
  }
  subscribe();
  clientListeners.add(subscribe);
  return () => {
    clientListeners.delete(subscribe);
    subscription.unsubscribe();
  };
}

export async function signInWithPersistence(email, password, rememberMe) {
  const nextKey = rememberMe ? null : tabKey ?? `${authKey}-tab-${crypto.randomUUID()}`;
  const client = nextKey === tabKey ? supabase : createSessionClient(nextKey, false);
  try {
    const response = await client.auth.signInWithPassword({ email, password });
    if (!response.error && client !== supabase) {
      if (nextKey) tabStore.setItem(tabKeyMarker, nextKey);
      else tabStore.removeItem(tabKeyMarker);
      const previousClient = supabase;
      supabase = client;
      tabKey = nextKey;
      for (const listen of clientListeners) listen();
      void previousClient.auth.dispose();
    }
    return response;
  } finally {
    if (client !== supabase) void client.auth.dispose();
  }
}
