import { useSyncExternalStore } from 'react';
import type { Lang } from '../core/money';

export interface Prefs {
  lang: Lang;
  theme: 'dark' | 'light';
  /** Minutes in the background before it locks. 0 is right away. */
  lockAfter: 0 | 1 | 5;
  haptics: boolean;
}

/** Needed before anything is unlocked, so it isn't encrypted. Nothing personal in it. */
const KEY = 'vault-prefs';
const BAR = { dark: '#2a1856', light: '#d3c5f6' };

function read(): Prefs {
  const first: Prefs = { lang: navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en', theme: 'dark', lockAfter: 1, haptics: true };
  try {
    return { ...first, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) };
  } catch {
    return first;
  }
}

let prefs = read();
const listeners = new Set<() => void>();

function show() {
  const root = document.documentElement;
  root.lang = prefs.lang === 'fr' ? 'fr-CA' : 'en-CA';
  root.dataset.theme = prefs.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[prefs.theme]);
}
show();

export const getPrefs = (): Prefs => prefs;

export function setPrefs(patch: Partial<Prefs>): void {
  prefs = { ...prefs, ...patch };
  show();
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // No room: it still works until the app closes.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const usePrefs = (): Prefs => useSyncExternalStore(subscribe, getPrefs);

/** A light tap, for buttons that do something. */
export function buzz(pattern: number | number[] = 8): void {
  if (prefs.haptics) navigator.vibrate?.(pattern);
}
