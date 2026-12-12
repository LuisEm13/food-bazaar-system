import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { RealtimeContext } from './useRealtime';
import { invalidateSharedRead } from '../services/api';

const memberTopic = 'kkc-bazaar';
const adminTopic = 'kkc-bazaar-admin';
const memberDomains = new Set(['events','catalog','customers','orders','receivables']);
const adminDomains = new Set(['inventory','templates','history','finance','openings']);
const cleanups = new WeakMap();

export default function RealtimeProvider({ admin, children }) {
  const listeners = useRef(new Map());
  const [status, setStatus] = useState(() => navigator.onLine ? 'Reconnecting' : 'Offline');
  const subscribe = useCallback((domains, reload) => {
    const key = Symbol();
    listeners.current.set(key,{ domains:domains.split(' '),reload });
    return () => { listeners.current.delete(key); };
  },[]);

  useEffect(() => {
    const client = supabase;
    const topics = admin ? [memberTopic,adminTopic] : [memberTopic];
    const channels = new Map();
    const retries = new Map();
    const ready = new Set();
    const changed = new Set();
    let disposed = false;
    let canConnect = false;
    let refreshTimer;
    let hiddenAt = null;

    function queueRefresh(domains) {
      for (const domain of domains) changed.add(domain);
      if (refreshTimer !== undefined) return;
      // Multiple rows and tables can change together, so reload each affected view once.
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        const batch = new Set(changed);
        changed.clear();
        if (batch.has('catalog') || batch.has('*')) invalidateSharedRead('categories');
        for (const { domains,reload } of listeners.current.values()) {
          if (batch.has('*') || domains.some((domain) => batch.has(domain))) reload();
        }
      },100);
    }

    function updateStatus() {
      setStatus(!navigator.onLine ? 'Offline' : ready.size === topics.length ? 'Live' : 'Reconnecting');
    }

    function connect(topic) {
      if (disposed || !canConnect || !navigator.onLine || channels.has(topic)) return;
      const domains = topic === adminTopic ? adminDomains : memberDomains;
      const channel = client.channel(topic,{ config:{ private:true } });
      channels.set(topic,channel);
      channel.on('broadcast',{ event:'*' },({ event }) => {
        if (!disposed && domains.has(event)) queueRefresh([event]);
      }).subscribe((state) => {
        if (disposed || channels.get(topic) !== channel) return;
        if (state === 'SUBSCRIBED') {
          ready.add(topic);
          queueRefresh(domains);
        } else {
          ready.delete(topic);
          if (state === 'CLOSED') {
            channels.delete(topic);
            retries.set(topic,window.setTimeout(() => {
              retries.delete(topic);
              connect(topic);
            },2000));
          }
        }
        updateStatus();
      });
    }

    function online() {
      topics.forEach(connect);
      updateStatus();
      queueRefresh(['*']);
    }
    function visible() {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (navigator.onLine && (ready.size !== topics.length || (hiddenAt !== null && Date.now()-hiddenAt >= 30000))) queueRefresh(['*']);
      hiddenAt = null;
    }
    void (cleanups.get(client) ?? Promise.resolve()).then(() => {
      canConnect = true;
      topics.forEach(connect);
    });
    window.addEventListener('online',online);
    window.addEventListener('offline',updateStatus);
    document.addEventListener('visibilitychange',visible);
    return () => {
      disposed = true;
      window.removeEventListener('online',online);
      window.removeEventListener('offline',updateStatus);
      document.removeEventListener('visibilitychange',visible);
      window.clearTimeout(refreshTimer);
      for (const retry of retries.values()) window.clearTimeout(retry);
      if (channels.size) cleanups.set(client,Promise.allSettled([...channels.values()].map((channel) => client.removeChannel(channel))));
    };
  },[admin]);

  return <RealtimeContext.Provider value={{ status,subscribe }}>{children}</RealtimeContext.Provider>;
}
