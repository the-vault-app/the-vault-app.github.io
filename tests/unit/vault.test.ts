import 'fake-indexeddb/auto';
import { afterEach, describe, expect, test } from 'vitest';
import type { Bytes } from '../../src/crypto/bytes';
import { KDF } from '../../src/crypto/kdf';
import { VaultDB } from '../../src/data/db';
import { type Budget, drop, put, type Rule } from '../../src/data/model';
import { Vault, waitAfter } from '../../src/data/vault';

const kdf = { ...KDF, memory: 64, passes: 1 };
let clock = 1_900_000_000_000;
let dbs = 0;
const names: string[] = [];
const freshName = () => {
  const name = `vault-test-${++dbs}`;
  names.push(name);
  return name;
};
const sensor = (secret: Bytes | null = new Uint8Array(32).fill(9), atCreation = true) => ({
  supported: async () => true,
  create: async () => ({ credentialId: new Uint8Array([1, 2, 3]), secret: atCreation ? secret : null }),
  get: async () => secret,
  forget: async () => {},
});
const load = async (name: string, extra: Partial<ConstructorParameters<typeof Vault>[0]> = {}) => {
  const vault = new Vault({ db: new VaultDB(name), kdf, now: () => clock, passkeys: sensor(), ...extra });
  await vault.init();
  return vault;
};
const rule = (id: string, merchant: string): Rule => ({ id, merchant, categoryId: 'groceries', createdAt: 1 });
const moment = () => new Promise((done) => setTimeout(done, 25));
const kept = (vault: Vault) => [...vault.getState().data!.rule.keys()];
/** Makes the phone slow to write one thing. Call the result to let it through. */
const holdNextWrite = (db: VaultDB): (() => void) => {
  let letThrough = () => {};
  const gate = new Promise<void>((done) => (letThrough = done));
  const real = db.transaction.bind(db) as (...args: unknown[]) => unknown;
  Object.assign(db, {
    async transaction(...args: unknown[]) {
      Object.assign(db, { transaction: real });
      await gate;
      return real(...args);
    },
  });
  return letThrough;
};

afterEach(async () => {
  for (const name of names.splice(0)) indexedDB.deleteDatabase(name);
});

test('a new vault opens with what setup put in it', async () => {
  const vault = await load(freshName());
  expect(vault.getState().status).toBe('new');
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  expect(vault.getState().status).toBe('open');
  expect(vault.getState().data!.rule.get('r1')!.merchant).toBe('epicerie test');
});

test('nothing readable is written to the phone', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const db = new VaultDB(name);
  const rows = [...(await db.meta.toArray()), ...(await db.records.toArray())];
  const everything = rows.map((row) => JSON.stringify(row, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v))).join('\n');
  expect(rows.length).toBeGreaterThan(1);
  expect(everything).not.toMatch(/epicerie|groceries|135790/);
});

test('the right PIN opens it again after a restart', async () => {
  const name = freshName();
  await (await load(name)).create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const again = await load(name);
  expect(again.getState()).toMatchObject({ status: 'locked', data: null });
  expect(await again.unlockWithPin('135790')).toEqual({ ok: true });
  expect(again.getState().data!.rule.size).toBe(1);
});

test('waits grow after five wrong PINs', () => {
  expect([1, 4, 5, 6, 7, 8, 9, 20].map((fails) => waitAfter(fails) / 1000)).toEqual([0, 0, 30, 60, 300, 900, 3600, 3600]);
});

test('five wrong PINs make everyone wait, even after a restart, even with the right PIN', async () => {
  const name = freshName();
  await (await load(name)).create('135790', []);
  const vault = await load(name);
  for (const left of [4, 3, 2, 1]) expect(await vault.unlockWithPin('000000')).toEqual({ ok: false, reason: 'wrong', left });
  expect(await vault.unlockWithPin('000000')).toEqual({ ok: false, reason: 'wait', until: clock + 30_000 });
  const again = await load(name);
  expect(await again.unlockWithPin('135790')).toEqual({ ok: false, reason: 'wait', until: clock + 30_000 });
  clock += 30_001;
  expect(await again.unlockWithPin('000000')).toEqual({ ok: false, reason: 'wait', until: clock + 60_000 });
  clock += 60_001;
  expect(await again.unlockWithPin('135790')).toEqual({ ok: true });
  again.lock();
  expect(await again.unlockWithPin('000000')).toEqual({ ok: false, reason: 'wrong', left: 4 });
});

test('closing the app during a check does not give a free try', async () => {
  const name = freshName();
  await (await load(name)).create('135790', []);
  const crashing = await load(name, { deriveKey: () => Promise.reject(new Error('killed')) });
  for (let i = 0; i < 5; i++) await expect(crashing.unlockWithPin('000000')).rejects.toThrow('killed');
  expect(await (await load(name)).unlockWithPin('135790')).toMatchObject({ ok: false, reason: 'wait' });
  clock += 60_000;
});

test('locking removes everything from memory', async () => {
  const vault = await load(freshName());
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  vault.lock();
  expect(vault.getState()).toMatchObject({ status: 'locked', data: null });
  await expect(vault.commit([put('rule', rule('r2', 'x'))])).rejects.toThrow();
});

test('changing the PIN keeps the data and retires the old PIN', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  expect(await vault.changePin('111111', '246802')).toMatchObject({ ok: false, reason: 'wrong' });
  expect(await vault.changePin('135790', '246802')).toEqual({ ok: true });
  const again = await load(name);
  expect(await again.unlockWithPin('135790')).toMatchObject({ ok: false });
  expect(await again.unlockWithPin('246802')).toEqual({ ok: true });
  expect(again.getState().data!.rule.size).toBe(1);
});

test('a PIN can be checked without changing anything, and counts as a try', async () => {
  const vault = await load(freshName());
  await vault.create('135790', []);
  expect(await vault.testPin('111111')).toEqual({ ok: false, reason: 'wrong', left: 4 });
  expect(await vault.testPin('111111')).toEqual({ ok: false, reason: 'wrong', left: 3 });
  expect(await vault.testPin('135790')).toEqual({ ok: true });
  expect(await vault.testPin('111111')).toEqual({ ok: false, reason: 'wrong', left: 4 });
});

test('the fingerprint opens the vault, also when the sensor only answers at sign-in', async () => {
  for (const atCreation of [true, false]) {
    const name = freshName();
    const passkeys = sensor(new Uint8Array(32).fill(5), atCreation);
    const vault = await load(name, { passkeys });
    await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
    expect(vault.getState().fingerprint).toBe(false);
    expect(await vault.addFingerprint('135790')).toBe('added');
    expect(vault.getState().fingerprint).toBe(true);
    const again = await load(name, { passkeys });
    expect(again.getState().fingerprint).toBe(true);
    expect(await again.unlockWithFingerprint()).toBe(true);
    expect(again.getState().data!.rule.size).toBe(1);
  }
});

test('a phone that cannot tie the fingerprint to a key says so and keeps the PIN', async () => {
  const vault = await load(freshName(), { passkeys: sensor(null) });
  await vault.create('135790', []);
  expect(await vault.addFingerprint('999999')).toBe('wrong-pin');
  expect(await vault.addFingerprint('135790')).toBe('not-supported');
  expect(vault.getState().fingerprint).toBe(false);
});

test('a fingerprint can be removed, and a foreign one opens nothing', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', []);
  await vault.addFingerprint('135790');
  const stranger = await load(name, { passkeys: sensor(new Uint8Array(32).fill(1)) });
  expect(await stranger.unlockWithFingerprint()).toBe(false);
  expect(stranger.getState().status).toBe('locked');
  await vault.removeFingerprint();
  expect((await load(name)).getState().fingerprint).toBe(false);
});

test('the phone is told when a passkey is no longer needed', async () => {
  const forgotten: Bytes[] = [];
  const passkeys = { ...sensor(), forget: async (id: Bytes) => void forgotten.push(id) };
  const vault = await load(freshName(), { passkeys });
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const backup = await vault.readBackup(await vault.exportBackup('my backup words'), 'my backup words');
  const add = async (pin: string) => {
    forgotten.length = 0;
    expect(await vault.addFingerprint(pin)).toBe('added');
    expect(forgotten).toEqual([]);
  };
  const id = new Uint8Array([1, 2, 3]);

  await add('135790');
  await vault.removeFingerprint();
  expect(forgotten).toEqual([id]);
  await add('135790');
  await vault.restore(backup, '246802');
  expect(forgotten).toEqual([id]);
  await add('246802');
  await vault.restore(backup);
  expect(forgotten).toEqual([]);
  await vault.erase();
  expect(forgotten).toEqual([id]);
});

test('a passkey that turns out to be no use doesn’t stay on the phone', async () => {
  const forgotten: Bytes[] = [];
  const forget = async (id: Bytes) => void forgotten.push(id);
  const cancelled = async () => Promise.reject(new DOMException('closed', 'NotAllowedError'));
  for (const passkeys of [{ ...sensor(null), forget }, { ...sensor(undefined, false), get: cancelled, forget }]) {
    forgotten.length = 0;
    const vault = await load(freshName(), { passkeys });
    await vault.create('135790', []);
    expect(['not-supported', 'cancelled']).toContain(await vault.addFingerprint('135790'));
    expect(forgotten).toEqual([new Uint8Array([1, 2, 3])]);
  }
});

test('a phone that doesn’t take that hint still turns it off', async () => {
  const vault = await load(freshName(), { passkeys: { ...sensor(), forget: async () => { throw new TypeError('no idea'); } } });
  await vault.create('135790', []);
  await vault.addFingerprint('135790');
  await vault.removeFingerprint();
  expect(vault.getState().fingerprint).toBe(false);
});

test('quick changes to the same record land in order', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', []);
  const budget = (cents: number): Budget => ({ id: 'b1', categoryId: 'fun', cents, period: 'month', createdAt: 1 });
  await Promise.all([1, 2, 3, 4, 5].map((cents) => vault.commit([put('budget', budget(cents))])));
  const again = await load(name);
  await again.unlockWithPin('135790');
  expect(again.getState().data!.budget.get('b1')!.cents).toBe(5);
  await again.commit([drop('budget', 'b1')]);
  expect(again.getState().data!.budget.size).toBe(0);
});

test('an update sees the latest data, not what the screen had', async () => {
  const vault = await load(freshName());
  await vault.create('135790', [put('budget', { id: 'b1', categoryId: 'fun', cents: 1, period: 'month', createdAt: 1 })]);
  const double = () => vault.update((data) => [put('budget', { ...data.budget.get('b1')!, cents: data.budget.get('b1')!.cents * 2 })]);
  await Promise.all([double(), double(), double()]);
  expect(vault.getState().data!.budget.get('b1')!.cents).toBe(8);
});

test('a failed save changes nothing and later saves still work', async () => {
  const vault = await load(freshName());
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  await expect(vault.update(() => { throw new Error('bad'); })).rejects.toThrow('bad');
  await vault.commit([put('rule', rule('r2', 'boulangerie test'))]);
  expect(vault.getState().data!.rule.size).toBe(2);
});

test('a backup restores on a new phone with a new PIN', async () => {
  const vault = await load(freshName());
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const text = await vault.exportBackup('my backup words');
  const name = freshName();
  const phone = await load(name);
  await expect(phone.readBackup(text, 'wrong')).rejects.toMatchObject({ reason: 'password' });
  expect(phone.getState().status).toBe('new');
  const backup = await phone.readBackup(text, 'my backup words');
  expect(backup.count).toBe(1);
  await phone.restore(backup, '246802');
  expect(phone.getState().data!.rule.get('r1')!.merchant).toBe('epicerie test');
  const again = await load(name);
  expect(await again.unlockWithPin('246802')).toEqual({ ok: true });
});

test('restoring over a forgotten PIN replaces the old vault completely', async () => {
  const other = await load(freshName());
  await other.create('222222', [put('rule', rule('r9', 'librairie test'))]);
  const text = await other.exportBackup('my backup words');
  const name = freshName();
  await (await load(name)).create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const locked = await load(name);
  await locked.restore(await locked.readBackup(text, 'my backup words'), '246802');
  expect([...locked.getState().data!.rule.keys()]).toEqual(['r9']);
  expect(await (await load(name)).unlockWithPin('135790')).toMatchObject({ ok: false });
  expect(await new VaultDB(name).records.count()).toBe(1);
});

test('restoring while open keeps the PIN', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  const text = await vault.exportBackup('my backup words');
  await vault.commit([put('rule', rule('r2', 'boulangerie test'))]);
  await vault.restore(await vault.readBackup(text, 'my backup words'));
  expect([...vault.getState().data!.rule.keys()]).toEqual(['r1']);
  expect(await (await load(name)).unlockWithPin('135790')).toEqual({ ok: true });
});

describe('while the phone is still writing a save', () => {
  const open = async () => {
    const name = freshName();
    const db = new VaultDB(name);
    const vault = await load(name, { db });
    await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
    const backup = await vault.readBackup(await vault.exportBackup('my backup words'), 'my backup words');
    const meanwhile = async (action: () => Promise<unknown>) => {
      const letThrough = holdNextWrite(db);
      const late = vault.commit([put('rule', rule('r2', 'boulangerie test'))]);
      await moment();
      const other = action();
      await moment();
      letThrough();
      await Promise.all([late, other]);
    };
    return { name, db, vault, backup, meanwhile };
  };

  test('restoring a backup keeps only what is in the backup', async () => {
    const { name, vault, backup, meanwhile } = await open();
    await meanwhile(() => vault.restore(backup));
    expect(kept(vault)).toEqual(['r1']);
    const again = await load(name);
    await again.unlockWithPin('135790');
    expect(kept(again)).toEqual(['r1']);
  });

  test('restoring with a new PIN leaves nothing the new PIN can\'t open', async () => {
    const { name, vault, backup, meanwhile } = await open();
    await meanwhile(() => {
      vault.lock();
      return vault.restore(backup, '246802');
    });
    const again = await load(name);
    expect(await again.unlockWithPin('246802')).toEqual({ ok: true });
    expect(kept(again)).toEqual(['r1']);
  });

  test('erasing erases that too', async () => {
    const { db, vault, meanwhile } = await open();
    await meanwhile(() => vault.erase());
    expect(await db.records.count()).toBe(0);
    expect(vault.getState()).toMatchObject({ status: 'new', data: null });
  });

  test('opening again shows it', async () => {
    const { vault, meanwhile } = await open();
    await meanwhile(() => {
      vault.lock();
      return vault.unlockWithPin('135790');
    });
    expect(kept(vault)).toEqual(['r1', 'r2']);
  });

  test('a backup file has it in', async () => {
    const { vault, meanwhile } = await open();
    let text = '';
    await meanwhile(async () => (text = await vault.exportBackup('my backup words')));
    expect((await vault.readBackup(text, 'my backup words')).count).toBe(2);
  });

  test('locking in the middle of a restore leaves nothing readable', async () => {
    const { db, vault, backup } = await open();
    const letThrough = holdNextWrite(db);
    const restoring = vault.restore(backup);
    await moment();
    vault.lock();
    letThrough();
    await restoring;
    expect(vault.getState()).toMatchObject({ status: 'locked', data: null });
    expect(await vault.unlockWithPin('135790')).toEqual({ ok: true });
    expect(kept(vault)).toEqual(['r1']);
  });
});

test('erasing leaves nothing behind', async () => {
  const name = freshName();
  const vault = await load(name);
  await vault.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
  await vault.erase();
  expect(vault.getState().status).toBe('new');
  const db = new VaultDB(name);
  expect((await db.meta.count()) + (await db.records.count())).toBe(0);
});

// The installed app, and the browser tab it came from.
describe('open in two windows', () => {
  const two = async () => {
    const name = freshName();
    const [app, tab] = [await load(name), await load(name)];
    await app.create('135790', [put('rule', rule('r1', 'epicerie test'))]);
    return { name, app, tab };
  };

  test('a welcome screen left open can’t set it up a second time', async () => {
    const { app, tab } = await two();
    await expect(tab.create('246802', [])).rejects.toThrow();
    expect(tab.getState().status).toBe('locked');
    expect(await tab.unlockWithPin('135790')).toEqual({ ok: true });
    expect(kept(tab)).toEqual(['r1']);
    expect(app.getState().data!.rule.size).toBe(1);
  });

  test('a welcome screen left open can’t put an old backup over it', async () => {
    const { app, tab } = await two();
    const old = await tab.readBackup(await app.exportBackup('my backup words'), 'my backup words');
    await app.commit([put('rule', rule('r2', 'boulangerie test'))]);
    await expect(tab.restore(old, '246802')).rejects.toThrow();
    expect(await tab.unlockWithPin('135790')).toEqual({ ok: true });
    expect(kept(tab)).toEqual(['r1', 'r2']);
  });

  test('only the one you opened last can save, so nothing old lands on top of something new', async () => {
    const { name, app } = await two();
    const tab = await load(name);
    await tab.unlockWithPin('135790');
    await tab.commit([put('rule', rule('r1', 'changed in the tab'))]);

    await expect(app.update((data) => [put('rule', { ...data.rule.get('r1')!, categoryId: 'fun' })])).rejects.toThrow();
    expect(app.getState()).toMatchObject({ status: 'locked', data: null });
    await app.unlockWithPin('135790');
    expect(app.getState().data!.rule.get('r1')).toMatchObject({ merchant: 'changed in the tab', categoryId: 'groceries' });
    await app.commit([put('rule', rule('r2', 'boulangerie test'))]);
    await expect(tab.commit([put('rule', rule('r3', 'librairie test'))])).rejects.toThrow();
    expect(kept(app)).toEqual(['r1', 'r2']);
  });

  test('a window you left behind can’t make an old backup, or restore one', async () => {
    const { name, app } = await two();
    const backup = await app.readBackup(await app.exportBackup('my backup words'), 'my backup words');
    const tab = await load(name);
    await tab.unlockWithPin('135790');
    await tab.commit([put('rule', rule('r2', 'boulangerie test'))]);
    await expect(app.exportBackup('my backup words')).rejects.toThrow();
    await app.unlockWithPin('135790');
    await expect(tab.restore(backup)).rejects.toThrow();
    expect(kept(app)).toEqual(['r1', 'r2']);
  });

  test('a window left open can’t write into a vault that was replaced or erased', async () => {
    const { name, app } = await two();
    const tab = await load(name);
    await tab.restore(await tab.readBackup(await app.exportBackup('my backup words'), 'my backup words'), '246802');
    await expect(app.commit([put('rule', rule('r2', 'boulangerie test'))])).rejects.toThrow();
    const again = await load(name);
    expect(await again.unlockWithPin('246802')).toEqual({ ok: true });
    expect(kept(again)).toEqual(['r1']);

    await tab.erase();
    await expect(again.commit([put('rule', rule('r2', 'boulangerie test'))])).rejects.toThrow();
    expect(again.getState().status).toBe('new');
    expect(await new VaultDB(name).records.count()).toBe(0);
  });

  test('two wrong PINs at the same moment count as two', async () => {
    const { name, app } = await two();
    const tab = await load(name);
    await Promise.all([app.testPin('111113'), tab.unlockWithPin('111114')]);
    expect(await tab.unlockWithPin('111115')).toEqual({ ok: false, reason: 'wrong', left: 2 });
  });
});
