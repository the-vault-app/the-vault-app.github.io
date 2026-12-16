import Dexie, { type Table } from 'dexie';
import type { Bytes } from '../crypto/bytes';
import type { Sealed } from '../crypto/cipher';
import type { KdfSettings } from '../crypto/kdf';
import type { Kind } from './model';

export interface SealedRecord extends Sealed {
  kind: Kind;
  id: string;
}

/** What the lock needs before anything is decrypted. Nothing personal. */
export type MetaRow =
  | ({ key: 'pin'; salt: Bytes; kdf: KdfSettings } & Sealed)
  | ({ key: 'fingerprint'; credentialId: Bytes; salt: Bytes } & Sealed)
  | { key: 'tries'; fails: number; until: number }
  /** The window that opened it last. Only that one may save. */
  | { key: 'window'; id: string };

export class VaultDB extends Dexie {
  readonly meta!: Table<MetaRow, string>;
  readonly records!: Table<SealedRecord, [string, string]>;

  constructor(name = 'the-vault') {
    super(name);
    this.version(1).stores({ meta: 'key', records: '[kind+id]' });
  }

  async row<K extends MetaRow['key']>(key: K): Promise<Extract<MetaRow, { key: K }> | undefined> {
    return (await this.meta.get(key)) as Extract<MetaRow, { key: K }> | undefined;
  }
}
