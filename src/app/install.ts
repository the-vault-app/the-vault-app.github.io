import { useSyncExternalStore } from 'react';

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let waiting: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const set = (next: InstallPrompt | null) => {
  waiting = next;
  for (const listener of listeners) listener();
};

addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  set(event as InstallPrompt);
});
addEventListener('appinstalled', () => set(null));

/**
 * A phone running out of room may clear the websites it thinks nobody needs. It often promises to keep this one
 * only once it's installed, so after a no it gets asked again at the next opening.
 */
export async function keepData(): Promise<void> {
  if (await navigator.storage?.persisted?.()) return;
  await navigator.storage?.persist?.();
}

/** Shows the phone's own install window. Null when it's already installed or the browser can't. */
export function useInstall(): (() => void) | null {
  const prompt = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => waiting,
  );
  return prompt && (() => void prompt.prompt().then(() => set(null)));
}
