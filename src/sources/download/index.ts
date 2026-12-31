import { type ISODate, todayISO } from '../../core/dates';
import type { Download, Source } from '../types';
import { readCsv } from './csv';
import { isOfx, readOfx } from './ofx';
import { DownloadProblem } from './problem';

export { DownloadProblem } from './problem';

/** Years of transactions fit in this. */
const MOST = 5_000_000;

function decode(bytes: Uint8Array): string {
  if (!bytes.length || bytes.length > MOST) throw new DownloadProblem('unknown');
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  let text: string;
  try {
    text = new TextDecoder(wide ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Older files keep their accents this way.
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  // Text has no such letters. Pictures and other files do.
  if (/[\0-\x08\x0e-\x1f]/.test(text)) throw new DownloadProblem('unknown');
  return text;
}

/** Reads what a bank's website lets you download, any day of the month. Some say in the file's name which account it is. */
export function readDownload(bytes: Uint8Array, today: ISODate = todayISO(), name = ''): Download[] {
  const text = decode(bytes);
  const found = isOfx(text) ? readOfx(text, today) : readCsv(text, today, name);
  if (!found.length) throw new DownloadProblem('unknown');
  if (found.every(({ lines, closing }) => !lines.length && closing === null)) throw new DownloadProblem('empty');
  return found;
}

export const downloadSource: Source<Uint8Array, Download> = { id: 'download', read: async (bytes) => readDownload(bytes) };
