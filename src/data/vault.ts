import { openBackup, sealBackup } from '../crypto/backup';
import { type Bytes, randomBytes } from '../crypto/bytes';
import { importKey, open, openBytes, seal, sealBytes } from '../crypto/cipher';
import { KDF, type KdfSettings, keyFromSecret, keyFromSensor } from '../crypto/kdf';
import { devicePasskeys, type Passkeys } from '../crypto/passkey';
import { type SealedRecord, VaultDB } from './db';
import { todayISO } from '../core/dates';
import { applyChanges, type Change, emptyData, type Kind, KINDS, newId, type VaultData } from './model';
import { savingsToGoal } from './upgrade';

export type VaultStatus = 'loading' | 'new' | 'locked' | 'open';

export interface VaultState {
  readonly status: VaultStatus;
  /** Decrypted records. Only present while open. */
  readonly data: VaultData | null;
  readonly fingerprint: boolean;
}

export type Unlock = { ok: true } | { ok: false; reason: 'wrong'; left: number } | { ok: false; reason: 'wait'; until: number };

export interface Backup {
  readonly changes: readonly Change[];
  readonly count: number;
  readonly savedAt: number;
}

interface Deps {
  db: VaultDB;
  passkeys: Passkeys;
  now: () => number;
  kdf: KdfSettings;
  deriveKey: typeof keyFromSecret;
}

const FREE_TRIES = 5;
const WAITS = [30, 60, 300, 900, 3600];

/** Milliseconds to wait after this many wrong PINs in a row. */
export const waitAfter = (fails: number): number => (fails < FREE_TRIES ? 0 : WAITS[Math.min(fails - FREE_TRIES, WAITS.length - 1)]! * 1000);

const KEY_LABEL = 'data key';
const labelOf = (kind: Kind, id: string) => `${kind}:${id}`;

/** What an older version of the app saved, the way this one keeps it. */
const upgrade = (data: VaultData, now: number): Change[] => savingsToGoal(data, { today: todayISO(new Date(now)), now });

/**
 * Holds everything, encrypted on disk and decrypted in memory while open.
 * One random key encrypts the records. The PIN, and the fingerprint if added, each lock a copy of that key.
 *
 * The app can be open twice: installed, and in the browser tab it came from. Each window has its own copy in memory,
 * so only the one opened last may save. The others find out, and lock.
 */
export class Vault {
  private readonly deps: Deps;
  /** This window. */
  private readonly id = newId();
  private state: VaultState = { status: 'loading', data: null, fingerprint: false };
  private key: CryptoKey | null = null;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: Partial<Deps> = {}) {
    this.deps = { db: deps.db ?? new VaultDB(), passkeys: devicePasskeys, now: Date.now, kdf: KDF, deriveKey: keyFromSecret, ...deps };
  }

  readonly getState = (): VaultState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Partial<VaultState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  async init(): Promise<void> {
    const [pin, fingerprint] = await Promise.all([this.deps.db.row('pin'), this.deps.db.row('fingerprint')]);
    this.set({ status: pin ? 'locked' : 'new', data: null, fingerprint: !!fingerprint });
  }

  /** Looks again at what is really on the phone. Another window may have opened it, set it up, replaced it or erased it. */
  async refresh(): Promise<void> {
    const before = this.state;
    const { db } = this.deps;
    const [pin, fingerprint, window] = await Promise.all([db.row('pin'), db.row('fingerprint'), db.row('window')]);
    // Something happened here meanwhile: what was just read may be older.
    if (this.state !== before) return this.refresh();
    if (before.status === 'loading' || (before.status === 'open' && pin && window?.id === this.id)) return;
    const next: VaultState = { status: pin ? 'locked' : 'new', data: null, fingerprint: !!fingerprint };
    if (next.status === before.status && next.fingerprint === before.fingerprint) return;
    this.key = null;
    this.set(next);
  }

  // --- Opening and closing ------------------------------------------------

  async create(pin: string, changes: readonly Change[]): Promise<void> {
    if (this.state.status !== 'new') throw new Error('This vault already exists');
    await this.replaceAll(pin, changes);
  }

  async waitUntil(): Promise<number> {
    const tries = await this.deps.db.row('tries');
    return tries && tries.until > this.deps.now() ? tries.until : 0;
  }

  /** Checks a PIN and gives back the raw data key. Counts the try before checking, so quitting mid-check gains nothing. */
  private async checkPin(pin: string): Promise<{ result: Unlock; raw?: Bytes }> {
    const { db, now, deriveKey } = this.deps;
    // In one go, so two windows can't count their tries as the same one.
    const { row, fails, until } = await db.transaction('rw', db.meta, async () => {
      const row = await db.row('pin');
      if (!row) throw new Error('No vault yet');
      const tries = await db.row('tries');
      if (tries && tries.until > now()) return { until: tries.until };
      const fails = (tries?.fails ?? 0) + 1;
      const wait = waitAfter(fails);
      const until = wait ? now() + wait : 0;
      await db.meta.put({ key: 'tries', fails, until });
      return { row, fails, until };
    });
    if (!row) return { result: { ok: false, reason: 'wait', until } };
    const pinKey = await deriveKey(pin, row.salt, row.kdf);
    let raw: Bytes;
    try {
      raw = await openBytes(pinKey, row, KEY_LABEL);
    } catch {
      return { result: until ? { ok: false, reason: 'wait', until } : { ok: false, reason: 'wrong', left: FREE_TRIES - fails } };
    }
    await db.meta.delete('tries');
    return { result: { ok: true }, raw };
  }

  async unlockWithPin(pin: string): Promise<Unlock> {
    const { result, raw } = await this.checkPin(pin);
    if (raw) await this.openWith(raw);
    return result;
  }

  async unlockWithFingerprint(): Promise<boolean> {
    const row = await this.deps.db.row('fingerprint');
    if (!row) return false;
    const secret = await this.deps.passkeys.get(row.credentialId, row.salt);
    if (!secret) return false;
    let raw: Bytes;
    try {
      raw = await openBytes(await keyFromSensor(secret), row, KEY_LABEL);
    } catch {
      return false;
    }
    await this.deps.db.meta.delete('tries');
    await this.openWith(raw);
    return true;
  }

  private async openWith(raw: Bytes) {
    // A save from just before it locked may still be on its way.
    await this.queue;
    const key = await importKey(raw);
    raw.fill(0);
    const { db } = this.deps;
    const rows = await db.transaction('rw', db.meta, db.records, async () => {
      await db.meta.put({ key: 'window', id: this.id });
      return db.records.toArray();
    });
    const changes = await Promise.all(
      rows.map(async (row) => ({ kind: row.kind, id: row.id, value: await open(key, row, labelOf(row.kind, row.id)) }) as Change),
    );
    const data = applyChanges(emptyData(), changes);
    const newer = upgrade(data, this.deps.now());
    if (newer.length) {
      const { puts } = await this.sealAll(key, newer);
      await this.write(async () => void (await db.records.bulkPut(puts)));
    }
    this.key = key;
    this.set({ status: 'open', data: applyChanges(data, newer) });
  }

  lock(): void {
    if (this.state.status !== 'open') return;
    this.key = null;
    this.set({ status: 'locked', data: null });
  }

  // --- Changing PIN and fingerprint ----------------------------------------

  private async lockWithPin(raw: Bytes, pin: string) {
    const salt = randomBytes(16);
    const { kdf, deriveKey } = this.deps;
    return { key: 'pin' as const, salt, kdf, ...(await sealBytes(await deriveKey(pin, salt, kdf), raw, KEY_LABEL)) };
  }

  async testPin(pin: string): Promise<Unlock> {
    const { result, raw } = await this.checkPin(pin);
    raw?.fill(0);
    return result;
  }

  async changePin(current: string, next: string): Promise<Unlock> {
    const { result, raw } = await this.checkPin(current);
    if (raw) {
      await this.deps.db.meta.put(await this.lockWithPin(raw, next));
      raw.fill(0);
    }
    return result;
  }

  readonly fingerprintSupported = (): Promise<boolean> => this.deps.passkeys.supported();

  async addFingerprint(pin: string): Promise<'added' | 'wrong-pin' | 'not-supported' | 'cancelled'> {
    const { raw } = await this.checkPin(pin);
    if (!raw) return 'wrong-pin';
    const salt = randomBytes(32);
    let unused: { credentialId: Bytes } | undefined;
    try {
      const created = await this.deps.passkeys.create(salt);
      unused = created;
      // Some phones only answer at the next sign-in, not when the passkey is made.
      const secret = created.secret ?? (await this.deps.passkeys.get(created.credentialId, salt));
      if (!secret) return 'not-supported';
      const box = await sealBytes(await keyFromSensor(secret), raw, KEY_LABEL);
      await this.deps.db.meta.put({ key: 'fingerprint', credentialId: created.credentialId, salt, ...box });
      unused = undefined;
      this.set({ fingerprint: true });
      return 'added';
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) return 'cancelled';
      return 'not-supported';
    } finally {
      raw.fill(0);
      this.forget(unused);
    }
  }

  async removeFingerprint(): Promise<void> {
    const { db } = this.deps;
    const old = await db.row('fingerprint');
    await db.meta.delete('fingerprint');
    this.forget(old);
    this.set({ fingerprint: false });
  }

  /** A passkey nobody uses anymore. Not every phone takes the hint, and one left behind does no harm. */
  private forget(passkey: { credentialId: Bytes } | undefined): void {
    if (passkey) this.deps.passkeys.forget(passkey.credentialId).catch(() => {});
  }

  // --- Saving ---------------------------------------------------------------

  private async sealAll(key: CryptoKey, changes: readonly Change[]) {
    const puts: SealedRecord[] = await Promise.all(
      changes.filter(({ value }) => value).map(async ({ kind, id, value }) => ({ kind, id, ...(await seal(key, value, labelOf(kind, id))) })),
    );
    const drops = changes.filter(({ value }) => !value).map(({ kind, id }): [string, string] => [kind, id]);
    return { puts, drops };
  }

  /** Runs one thing after the other. A late save never lands on top of a restored or erased vault. */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work).catch(async (problem) => {
      await this.refresh().catch(() => {});
      throw problem;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  /** Throws once another window has opened it: what this one shows may be old by then. */
  private async checkWindow(): Promise<void> {
    if ((await this.deps.db.row('window'))?.id !== this.id) throw new Error('Open in another window');
  }

  /** Writes everything or nothing. */
  private write(work: () => Promise<void>): Promise<void> {
    const { db } = this.deps;
    return db.transaction('rw', db.meta, db.records, async () => {
      await this.checkWindow();
      await work();
    });
  }

  /** Each save sees the result of the one before. Memory changes only once the phone has saved. */
  update(work: (data: VaultData) => readonly Change[]): Promise<void> {
    return this.alone(async () => {
      const { key } = this;
      const { data } = this.state;
      if (!key || !data) throw new Error('The vault is locked');
      const changes = work(data);
      if (!changes.length) return;
      const { puts, drops } = await this.sealAll(key, changes);
      const { records } = this.deps.db;
      await this.write(async () => {
        if (drops.length) await records.bulkDelete(drops);
        if (puts.length) await records.bulkPut(puts);
      });
      if (this.key === key) this.set({ data: applyChanges(data, changes) });
    });
  }

  commit(changes: readonly Change[]): Promise<void> {
    return this.update(() => changes);
  }

  // --- Backup ---------------------------------------------------------------

  async exportBackup(password: string): Promise<string> {
    await this.alone(() => this.checkWindow());
    const { data } = this.state;
    if (!data) throw new Error('The vault is locked');
    const records = KINDS.flatMap((kind) => [...(data[kind] as ReadonlyMap<string, unknown>)].map(([id, value]) => ({ kind, id, value })));
    return sealBackup({ savedAt: this.deps.now(), records }, password, this.deps.kdf);
  }

  /** Opens and checks a backup without touching anything, the way this version keeps things. Throws a BackupError when it can't. */
  async readBackup(text: string, password: string): Promise<Backup> {
    const payload = (await openBackup(text, password)) as { savedAt: number; records: Change[] };
    const old = payload.records.filter(({ kind, id, value }) => KINDS.includes(kind) && id && value);
    const newer = upgrade(applyChanges(emptyData(), old), this.deps.now());
    const changes = [...old.filter(({ kind, id }) => !newer.some((change) => change.kind === kind && change.id === id)), ...newer];
    return { changes, count: changes.length, savedAt: payload.savedAt };
  }

  /** Replaces everything with the backup. Needs a new PIN unless the vault is open. */
  restore(backup: Backup, newPin?: string): Promise<void> {
    if (newPin) return this.replaceAll(newPin, backup.changes);
    return this.alone(async () => {
      const { key } = this;
      if (!key) throw new Error('A new PIN is needed');
      const { puts } = await this.sealAll(key, backup.changes);
      const { records } = this.deps.db;
      await this.write(async () => {
        await records.clear();
        await records.bulkPut(puts);
      });
      if (this.key === key) this.set({ data: applyChanges(emptyData(), backup.changes) });
    });
  }

  /** From any window, like erasing: if you forgot your PIN, the one you're in never opened it. */
  private replaceAll(pin: string, changes: readonly Change[]): Promise<void> {
    return this.alone(async () => {
      const raw = randomBytes(32);
      const key = await importKey(raw);
      const pinRow = await this.lockWithPin(raw, pin);
      raw.fill(0);
      const { puts } = await this.sealAll(key, changes);
      const { db } = this.deps;
      const first = this.state.status === 'new';
      const old = await db.transaction('rw', db.meta, db.records, async () => {
        // A welcome screen can stay open while you set it up in another window. Nothing may be lost to it.
        if (first && (await db.row('pin'))) throw new Error('Set up in another window');
        const passkey = await db.row('fingerprint');
        await Promise.all([db.meta.clear(), db.records.clear()]);
        await db.meta.bulkPut([pinRow, { key: 'window', id: this.id }]);
        await db.records.bulkPut(puts);
        return passkey;
      });
      this.forget(old);
      this.key = key;
      this.set({ status: 'open', data: applyChanges(emptyData(), changes), fingerprint: false });
    });
  }

  erase(): Promise<void> {
    return this.alone(async () => {
      const { db } = this.deps;
      const old = await db.transaction('rw', db.meta, db.records, async () => {
        const passkey = await db.row('fingerprint');
        await Promise.all([db.meta.clear(), db.records.clear()]);
        return passkey;
      });
      this.forget(old);
      this.key = null;
      this.set({ status: 'new', data: null, fingerprint: false });
    });
  }
}
