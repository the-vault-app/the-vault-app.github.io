import type { SheetRequest } from './context';
import { holdLock, vault } from './vault';

/** Opens the phone's file picker. Empty when you change your mind. */
function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    Object.assign(input, { type: 'file', accept, multiple, hidden: true });
    // The picker puts the app in the background. That's no reason to lock.
    const release = holdLock();
    const done = () => {
      release();
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.addEventListener('change', done, { once: true });
    input.addEventListener('cancel', done, { once: true });
    document.body.append(input);
    input.click();
  });
}

/** No type filter: phones often forget what kind of file a backup is. */
export const pickBackup = async (): Promise<File | null> => (await pickFiles('', false))[0] ?? null;

/** Files from the bank that came while the app was locked. They wait in memory until you open it. */
let waiting: File[] = [];
export function takeWaiting(): File[] {
  const files = waiting;
  waiting = [];
  return files;
}

/** No type filter here either: phones grey out the bank's downloads, because they don't know that kind of file. */
export async function pickBankFiles(open: (request: SheetRequest) => void): Promise<void> {
  const files = await pickFiles('', true);
  if (!files.length) return;
  if (vault.getState().status === 'open') open({ sheet: 'import', files });
  else waiting = files;
}
