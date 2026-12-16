import { expect, test } from 'vitest';
import { BackupError, openBackup, sealBackup } from '../../src/crypto/backup';
import { open, seal } from '../../src/crypto/cipher';
import { KDF, keyFromSecret } from '../../src/crypto/kdf';

const fast = { ...KDF, memory: 256, passes: 1 };
const salt = new Uint8Array(16).fill(7);

test('the PIN key uses the slow settings from the design', () => {
  expect(KDF).toEqual({ name: 'argon2id', memory: 65536, passes: 3, lanes: 1 });
});

test('the same secret opens it, another one does not', async () => {
  const box = await seal(await keyFromSecret('135790', salt, fast), { hello: 'vault' }, 'a:1');
  expect(await open(await keyFromSecret('135790', salt, fast), box, 'a:1')).toEqual({ hello: 'vault' });
  await expect(open(await keyFromSecret('135791', salt, fast), box, 'a:1')).rejects.toThrow();
});

test('a record copied over another one is refused', async () => {
  const key = await keyFromSecret('135790', salt, fast);
  const box = await seal(key, { cents: 5 }, 'transaction:1');
  await expect(open(key, box, 'transaction:2')).rejects.toThrow();
});

test('the same value never encrypts to the same bytes twice', async () => {
  const key = await keyFromSecret('135790', salt, fast);
  const [a, b] = [await seal(key, 'x', 'a:1'), await seal(key, 'x', 'a:1')];
  expect(a.iv).not.toEqual(b.iv);
  expect(a.data).not.toEqual(b.data);
});

test('a backup survives the round trip, accents included, and shows nothing readable', async () => {
  const payload = { records: [{ kind: 'rule', id: '1', value: { merchant: 'Épicerie Métropolitaine' } }] };
  const text = await sealBackup(payload, 'correct horse', fast);
  expect(text).not.toMatch(/picerie|merchant|rule/);
  expect(/^[\x20-\x7e\n]+$/.test(text)).toBe(true);
  expect(await openBackup(text, 'correct horse')).toEqual(payload);
});

test('a wrong backup password, a cut file and a random file each say so', async () => {
  const text = await sealBackup({ records: [] }, 'correct horse', fast);
  const reason = (promise: Promise<unknown>) => promise.then(() => 'opened', (e: BackupError) => e.reason);
  expect(await reason(openBackup(text, 'wrong horse'))).toBe('password');
  expect(await reason(openBackup(text.slice(0, -40), 'correct horse'))).toBe('damaged');
  expect(await reason(openBackup('my shopping list', 'correct horse'))).toBe('not-a-backup');
  expect(await reason(openBackup('{"app":"other"}', 'correct horse'))).toBe('not-a-backup');
  const newer = text.replace('"version":1', '"version":99');
  expect(await reason(openBackup(newer, 'correct horse'))).toBe('too-new');
});

test('a backup that asks for absurd amounts of memory is refused', async () => {
  const text = await sealBackup({ records: [] }, 'correct horse', fast);
  const hostile = text.replace('"memory":256', '"memory":99999999');
  await expect(openBackup(hostile, 'correct horse')).rejects.toMatchObject({ reason: 'damaged' });
});
