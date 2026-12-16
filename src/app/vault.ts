import { useEffect, useSyncExternalStore } from 'react';
import { Vault, type VaultState } from '../data/vault';
import { createAutoLock } from './autolock';
import { getPrefs } from './prefs';

export const vault = new Vault();
export const useVault = (): VaultState => useSyncExternalStore(vault.subscribe, vault.getState);

const autoLock = createAutoLock({ lock: () => vault.lock(), minutes: () => getPrefs().lockAfter });
export const holdLock = autoLock.hold;

/** You locked it yourself, or you're in another window now: asking for your fingerprint right away would undo that. */
let onPurpose = false;
export function lockNow(): void {
  onPurpose = true;
  vault.lock();
}
export function wasLockedOnPurpose(): boolean {
  const was = onPurpose;
  onPurpose = false;
  return was;
}

const look = () => vault.refresh().catch(() => {});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') return autoLock.left();
  autoLock.back();
  void look();
});

// The app can be open twice. Windows tell each other when something happened, then look at what is on the phone.
const others = new BroadcastChannel('the-vault');
others.addEventListener('message', () => {
  onPurpose = vault.getState().status === 'open';
  void look().then(() => vault.getState().status === 'open' && (onPurpose = false));
});
let last = vault.getState();
vault.subscribe(() => {
  const now = vault.getState();
  if (now.status !== last.status || now.fingerprint !== last.fingerprint) others.postMessage('look');
  last = now;
});

/** Keeps the app open while this is on screen and you look something up elsewhere. */
export const useHoldLock = (): void => useEffect(() => autoLock.hold(), []);
