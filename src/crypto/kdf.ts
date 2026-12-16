import { argon2id } from 'hash-wasm';
import { type Bytes, utf8 } from './bytes';
import { importKey } from './cipher';

export interface KdfSettings {
  name: 'argon2id';
  /** Kilobytes. */
  memory: number;
  passes: number;
  lanes: number;
}

/** Slow on purpose: every guess at a PIN costs 64 MB of memory. */
export const KDF: KdfSettings = { name: 'argon2id', memory: 65536, passes: 3, lanes: 1 };

export async function keyFromSecret(secret: string, salt: Bytes, settings: KdfSettings = KDF): Promise<CryptoKey> {
  const hash = await argon2id({
    password: utf8(secret.normalize('NFC')),
    salt,
    memorySize: settings.memory,
    iterations: settings.passes,
    parallelism: settings.lanes,
    hashLength: 32,
    outputType: 'binary',
  });
  return importKey(new Uint8Array(hash));
}

/** The fingerprint sensor already returns strong random bytes, so no slow step is needed. */
export async function keyFromSensor(secret: Bytes): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8('the-vault fingerprint 1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
