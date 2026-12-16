import { useEffect, useSyncExternalStore } from 'react';
import { Vault, type VaultState } from '../data/vault';
import { createAutoLock } from './autolock';
import { getPrefs } from './prefs';

export const vault = new Vault();
export const useVault = (): VaultState => useSyncExternalStore(vault.subscribe, vault.getState);

const autoLock = createAutoLock({ lock: () => vault.lock(), minutes: () => getPrefs().lockAfter });
export const holdLock = autoLock.hold;

document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? autoLock.left() : autoLock.back()));

/** You locked it yourself: asking for your fingerprint right away would undo that. */
let byHand = false;
export function lockNow(): void {
  byHand = true;
  vault.lock();
}
export function wasLockedByHand(): boolean {
  const was = byHand;
  byHand = false;
  return was;
}

/** Keeps the app open while this is on screen and you look something up elsewhere. */
export const useHoldLock = (): void => useEffect(() => autoLock.hold(), []);
