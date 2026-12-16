import { useSyncExternalStore } from 'react';

export const ROUTES = ['home', 'activity', 'budgets', 'repeats', 'settings'] as const;
export type Route = (typeof ROUTES)[number];

const current = (): Route => {
  const name = location.hash.replace(/^#\/?/, '');
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : 'home';
};

const subscribe = (listener: () => void) => {
  addEventListener('hashchange', listener);
  return () => removeEventListener('hashchange', listener);
};

export const useRoute = (): Route => useSyncExternalStore(subscribe, current);

/** Android's back button always goes to Home first, then out of the app. */
export function go(route: Route): void {
  const from = current();
  if (from === route) return;
  if (route === 'home' && history.state?.fromHome) {
    history.back();
    return;
  }
  if (from === 'home') {
    location.hash = `/${route}`;
    history.replaceState({ fromHome: true }, '');
  } else {
    history.replaceState(history.state, '', route === 'home' ? './' : `#/${route}`);
    dispatchEvent(new HashChangeEvent('hashchange'));
  }
}
