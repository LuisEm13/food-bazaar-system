import { useSyncExternalStore } from 'react';
import filipino from './fil';

const storageKey = 'kkc-language';
const listeners = new Set();

function savedLanguage() {
  try { return window.localStorage.getItem(storageKey) === 'en' ? 'en' : 'fil'; }
  catch { return 'fil'; }
}

let language = savedLanguage();
export const getLanguage = () => language;
export const getLocale = () => language === 'en' ? 'en-PH' : 'fil-PH';

function updateLanguage(value) {
  if (value === language) return;
  language = value;
  document.documentElement.lang = getLocale();
  for (const listener of listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null) updateLanguage(savedLanguage());
  });
}

export function setLanguage(value) {
  const next = value === 'en' ? 'en' : 'fil';
  try { window.localStorage.setItem(storageKey,next); }
  catch { /* Language switching also works without persistent storage. */ }
  updateLanguage(next);
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLanguage() {
  return useSyncExternalStore(subscribe,getLanguage,getLanguage);
}

export function translate(text, variables) {
  if (typeof text !== 'string') return text;
  let localized = text;
  if (language === 'fil') {
    const key = text.trim().toLowerCase();
    if (Object.hasOwn(filipino,key)) localized = `${text.match(/^\s*/)[0]}${filipino[key]}${text.match(/\s*$/)[0]}`;
  }
  return variables ? localized.replace(/\{(\w+)\}/g,(whole,name) => variables[name] ?? whole) : localized;
}

export function translateError(message) {
  const stock = /^Insufficient stock for (.+)\.$/.exec(message ?? '');
  return stock ? translate('Insufficient stock for {product}.',{ product:stock[1] }) : translate(message);
}
