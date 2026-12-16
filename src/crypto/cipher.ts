import { type Bytes, fromUtf8, randomBytes, utf8 } from './bytes';

export interface Sealed {
  iv: Bytes;
  data: Bytes;
}

/** `label` is bound to the result: the same bytes are refused under any other label. */
export async function sealBytes(key: CryptoKey, bytes: Bytes, label: string): Promise<Sealed> {
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(label) }, key, bytes);
  return { iv, data: new Uint8Array(data) };
}

export async function openBytes(key: CryptoKey, { iv, data }: Sealed, label: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(label) }, key, data));
}

export const seal = (key: CryptoKey, value: unknown, label: string): Promise<Sealed> => sealBytes(key, utf8(JSON.stringify(value)), label);

export const open = async (key: CryptoKey, box: Sealed, label: string): Promise<unknown> => JSON.parse(fromUtf8(await openBytes(key, box, label)));

/** Once imported, the key can be used but never read back out. */
export const importKey = (bytes: Bytes): Promise<CryptoKey> => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
