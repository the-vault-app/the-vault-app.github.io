import { useSyncExternalStore } from 'react';

export const ROUTES = ['home', 'activity', 'budgets', 'bills', 'settings'] as const;
export type Route = (typeof ROUTES)[number];

/** `#/bills/debts` is the screen "bills" showing "debts". */
const address = () => location.hash.replace(/^#\/?/, '').split('/');

const current = (): Route => {
  const name = address()[0]!;
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : 'home';
};
const currentView = (): string => address()[1] ?? '';

const subscribe = (listener: () => void) => {
  addEventListener('hashchange', listener);
  return () => removeEventListener('hashchange', listener);
};

export const useRoute = (): Route => useSyncExternalStore(subscribe, current);
/** Which part of the screen is showing. Empty for its first one. */
export const useView = (): string => useSyncExternalStore(subscribe, currentView);

/** Android's back button always goes to Home first, then out of the app. */
export function go(route: Route, view = ''): void {
  const from = current();
  if (from === route && currentView() === view) return;
  if (route === 'home' && history.state?.fromHome) {
    history.back();
    return;
  }
  const to = `/${route}${view && `/${view}`}`;
  if (from === 'home') {
    location.hash = to;
    history.replaceState({ fromHome: true }, '');
  } else {
    history.replaceState(history.state, '', route === 'home' ? './' : `#${to}`);
    dispatchEvent(new HashChangeEvent('hashchange'));
  }
}
