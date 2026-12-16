import { fromBase64, fromUtf8, gunzip, gzip, randomBytes, toBase64, utf8 } from './bytes';
import { openBytes, sealBytes } from './cipher';
import { KDF, type KdfSettings, keyFromSecret } from './kdf';

const VERSION = 1;
const LABEL = `the-vault backup ${VERSION}`;

export class BackupError extends Error {
  constructor(readonly reason: 'not-a-backup' | 'too-new' | 'damaged' | 'password') {
    super(reason);
  }
}

interface BackupFile {
  app: 'the-vault';
  version: number;
  kdf: KdfSettings & { salt: string };
  iv: string;
  /** Fingerprint of the encrypted part, so a cut-off file isn't blamed on the password. */
  check: string;
  data: string;
}

const checksum = async (text: string) => toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text)))).slice(0, 16);

/** An encrypted plain-text file: Android lets any app save or share it. */
export async function sealBackup(payload: unknown, password: string, kdf: KdfSettings = KDF): Promise<string> {
  const salt = randomBytes(16);
  const key = await keyFromSecret(password, salt, kdf);
  const { iv, data } = await sealBytes(key, await gzip(utf8(JSON.stringify(payload))), LABEL);
  const body = toBase64(data);
  const file: BackupFile = { app: 'the-vault', version: VERSION, kdf: { ...kdf, salt: toBase64(salt) }, iv: toBase64(iv), check: await checksum(body), data: body };
  return JSON.stringify(file);
}

const sane = (kdf: KdfSettings) => kdf.memory <= 262144 && kdf.passes <= 10 && kdf.lanes <= 4;

export async function openBackup(text: string, password: string): Promise<unknown> {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{"app":"the-vault"')) throw new BackupError('not-a-backup');
  let file: BackupFile;
  try {
    file = JSON.parse(trimmed) as BackupFile;
  } catch {
    throw new BackupError('damaged');
  }
  if (file.version > VERSION) throw new BackupError('too-new');
  if (typeof file.data !== 'string' || !file.kdf || !sane(file.kdf) || (await checksum(file.data)) !== file.check) throw new BackupError('damaged');
  let zipped;
  try {
    const key = await keyFromSecret(password, fromBase64(file.kdf.salt), file.kdf);
    zipped = await openBytes(key, { iv: fromBase64(file.iv), data: fromBase64(file.data) }, LABEL);
  } catch {
    throw new BackupError('password');
  }
  return JSON.parse(fromUtf8(await gunzip(zipped)));
}
