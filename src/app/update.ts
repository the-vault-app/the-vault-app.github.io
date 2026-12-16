import { useSyncExternalStore } from 'react';
import { vault } from './vault';

const { serviceWorker } = navigator;
let registration: ServiceWorkerRegistration | undefined;
/** The first visit only installs the app. Any version after that is an update. */
let installed = Boolean(serviceWorker?.controller);
/** An update is there and waits for a good moment. */
let ready = false;
/** You tapped on it. */
let asked = false;
/** The new version is in charge, but this page still runs the old one. */
let behind = false;
let looked = Date.now();
const listeners = new Set<() => void>();

/** The browser only looks for a new version at a fresh start, and a phone can keep the app open for days. */
const LOOK_AGAIN = 3 * 3_600_000;

if (import.meta.env.PROD && serviceWorker) {
  window.addEventListener('load', () => void watch().catch(() => {}));
  // Only one version can be in charge, so another window of the app switches this one too.
  serviceWorker.addEventListener('controllerchange', () => {
    if (installed) fellBehind();
    installed = true;
  });
  // The old version's files are gone by then. What wasn't loaded yet, like the PDF reader, takes a new start.
  window.addEventListener('vite:preloadError', () => behind && location.reload());
}

/** Installs the app for offline use, then looks out for new versions. */
async function watch(): Promise<void> {
  const found = (registration = await serviceWorker.register('./sw.js'));
  const look = () => {
    if (found.waiting && found.active) offer();
    found.installing?.addEventListener('statechange', look);
  };
  found.addEventListener('updatefound', look);
  look();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' || Date.now() - looked < LOOK_AGAIN) return;
    looked = Date.now();
    void found.update().catch(() => {});
  });

  // The switch can also happen while this page starts, before it listens. Then the version in charge doesn't know its file.
  // Never asked while one is waiting: that keeps the old version busy, and it has to be idle to make room.
  if (!serviceWorker.controller || found.waiting) return;
  const current = await (await fetch('./')).text();
  const mine = document.querySelector<HTMLScriptElement>('script[type=module]')!.src;
  if (!current.includes(mine.split('/').pop()!)) fellBehind();
}

function fellBehind(): void {
  behind = true;
  offer();
}

/** Starting over asks for the PIN again, so it waits until you tap, or until the app is locked anyway. */
function offer(): void {
  installed = true;
  if (asked || vault.getState().status === 'locked') return go();
  if (ready) return;
  ready = true;
  for (const listener of listeners) listener();
  vault.subscribe(() => vault.getState().status === 'locked' && go());
}

function go(): void {
  if (behind) location.reload();
  else registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export function updateNow(): void {
  asked = true;
  go();
}

export const useUpdateReady = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => ready,
  );
