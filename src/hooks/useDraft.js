import { createContext, useContext, useState } from 'react';
import { useAuth } from './useAuth';
import { useBazaar } from './useBazaar';

const prefix = 'kkc-draft:v1:';
const lifetime = 8 * 60 * 60 * 1000;
const drafts = new Map();
const pending = new Map();
export const DraftContext = createContext(null);

function storage() {
  return window.sessionStorage;
}

function removeStored(key) {
  try { storage().removeItem(key); } catch { /* The in-memory draft still works. */ }
}

function flush(key) {
  clearTimeout(pending.get(key));
  pending.delete(key);
  const entry = drafts.get(key);
  if (!entry) return;
  try { storage().setItem(key, JSON.stringify({ expires:entry.expires, safe:entry.safe })); }
  catch { /* Storage may be disabled or full. */ }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { for (const key of pending.keys()) flush(key); });
}

function load(key) {
  if (!key) return null;
  let entry = drafts.get(key);
  if (!entry) {
    try {
      const stored = JSON.parse(storage().getItem(key));
      if (stored?.safe) entry = { expires:stored.expires, values:stored.safe, safe:stored.safe };
    } catch { /* Ignore unavailable or unreadable drafts. */ }
    if (entry) drafts.set(key, entry);
  }
  if (entry?.expires > Date.now()) return entry;
  if (entry) clearDraft(key);
  return null;
}

export function readDraft(key, field) {
  return load(key)?.values[field];
}

export function hasDraft(key) {
  const values = load(key)?.values;
  return Boolean(values && Object.keys(values).some((field) => !field.startsWith('$')));
}

export function hadDraftUpload(key) {
  return Object.entries(load(key)?.values ?? {}).some(([field,value]) => field.startsWith('file:') && value);
}

export function writeDraft(key, field, value, persist = false) {
  if (!key) return;
  const prior = load(key);
  const safe = { ...prior?.safe };
  if (persist && value !== undefined) safe[field] = value;
  else delete safe[field];
  drafts.set(key,{ expires:Date.now()+lifetime, values:{ ...prior?.values,[field]:value }, safe });
  if (persist || prior?.safe[field] !== undefined) {
    clearTimeout(pending.get(key));
    pending.set(key, setTimeout(() => flush(key),200));
  }
}

export function clearDraft(key) {
  clearTimeout(pending.get(key));
  pending.delete(key);
  drafts.delete(key);
  if (key) removeStored(key);
}

export function clearUserDrafts(user) {
  const userPrefix = prefix + user + ':';
  for (const key of drafts.keys()) if (key.startsWith(userPrefix)) clearDraft(key);
  try {
    for (let i=storage().length-1; i>=0; i--) {
      const key = storage().key(i);
      if (key?.startsWith(userPrefix)) clearDraft(key);
    }
  } catch { /* Browser storage is optional. */ }
}

export function draftKeyFor(user, event, form, record = '') {
  return user && form ? prefix + user + ':' + JSON.stringify([event ?? 'general',form,record]) : null;
}

export function useDraftKey(form, record = '', event) {
  const auth = useAuth();
  const bazaar = useBazaar();
  return draftKeyFor(auth?.user?.id,event ?? bazaar?.selected?.id,form,record);
}

export function useDraftState(field, initial, { key, persist = false } = {}) {
  const context = useContext(DraftContext);
  const scope = key ?? context;
  const [state,setState] = useState(() => initialValue(scope));
  function initialValue(draftKey) {
    const saved = readDraft(draftKey,field);
    return { scope:draftKey, value:saved !== undefined ? saved : typeof initial === 'function' ? initial() : initial };
  }
  if (state.scope !== scope) setState(initialValue(scope));
  return [state.value, (update) => {
    if (!scope) {
      setState((previous) => ({ scope, value:typeof update === 'function' ? update(previous.value) : update }));
      return;
    }
    // Read the latest value so successive updates can compose, including within one event.
    const stored = readDraft(scope,field);
    const previous = stored === undefined ? state.value : stored;
    const value = typeof update === 'function' ? update(previous) : update;
    writeDraft(scope,field,value,persist);
    setState({scope,value});
  }];
}

export function useDraftRequest(key, initial) {
  const [request] = useState(() => initial ?? crypto.randomUUID());
  return () => {
    const current = readDraft(key,'$request') ?? request;
    writeDraft(key,'$request',current);
    return current;
  };
}
