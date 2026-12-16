import { useSyncExternalStore } from 'react';
import { type ISODate, todayISO } from '../core/dates';

const subscribe = (listener: () => void) => {
  const timer = setInterval(listener, 20_000);
  document.addEventListener('visibilitychange', listener);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', listener);
  };
};

/** Moves on at midnight, even when the app stays open. */
export const useToday = (): ISODate => useSyncExternalStore(subscribe, () => todayISO());
