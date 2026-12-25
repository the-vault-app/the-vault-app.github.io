import 'fake-indexeddb/auto';
import { describe, expect, test } from 'vitest';
import { KDF } from '../../src/crypto/kdf';
import { summarize } from '../../src/core/summary';
import { changeSettings } from '../../src/data/actions';
import { VaultDB } from '../../src/data/db';
import { applyChanges, emptyData, type VaultData } from '../../src/data/model';
import { savingsToGoal } from '../../src/data/upgrade';
import { Vault } from '../../src/data/vault';
import { account, and, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

/** "Put away each week" was a setting until 1.1.0. */
const pay = { mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' }, weeklySavings: 5000 } as const;
const MONDAY = '2030-11-04';
const upgraded = (data: VaultData, today = MONDAY) => and(data, ...savingsToGoal(data, { today, now: 5000 }));

describe('"Put away each week" becomes a goal', () => {
  test('called Savings, with the same amount and nothing in it yet', () => {
    const data = upgraded(world(settings(pay), account(), repeat()));
    expect([...data.goal.values()]).toMatchObject([{ name: '', weekly: 5000, saved: 0 }]);
    expect(data.settings.get('settings')!.weeklySavings).toBe(0);
    expect(summarize(data, MONDAY).week).toMatchObject({ allowance: 80000 - 7500 - 5000, capped: true });
  });

  test('money that already left for your TFSA this week counts for this week', () => {
    const sent = (cents: number) => tx(FRIDAY, -cents, { kind: 'transfer', merchant: 'zed invest', createdAt: 3000 });
    const some = summarize(upgraded(world(settings(pay), account(), sent(2000))), MONDAY);
    expect(some.goals[0]).toMatchObject({ holds: 0, week: 3000, put: 2000 });
    expect(some.week.allowance).toBe(75000);
    expect(summarize(upgraded(world(settings(pay), account(), sent(9000))), MONDAY).goals[0]).toMatchObject({ week: 0, put: 5000, answered: true });
  });

  test('next to a pay smaller than the bills it did nothing, so nothing is planned', () => {
    const data = upgraded(world(settings(pay), account({ balance: 900000 }), repeat({ cents: 200000 })));
    expect([...data.goal.values()]).toEqual([{ id: 'savings', name: '', saved: 0, createdAt: 5000 }]);
  });

  test('happens once', () => {
    const once = upgraded(world(settings(pay), account()));
    expect(savingsToGoal(once, { today: MONDAY, now: 6000 })).toEqual([]);
    // Closed half way: the goal is there, the setting still is too.
    const half = and(once, ...changeSettings(once, { weeklySavings: 5000 }, MONDAY));
    expect(upgraded(half).goal.size).toBe(1);
    expect(upgraded(half).settings.get('settings')!.weeklySavings).toBe(0);
  });

  test('living off savings it did nothing, so it makes no goal', () => {
    const data = upgraded(world(settings({ weeklySavings: 5000 }), account()));
    expect(data.goal.size).toBe(0);
    expect(data.settings.get('settings')!.weeklySavings).toBe(0);
    expect(savingsToGoal(world(settings(), account()), { today: MONDAY, now: 1 })).toEqual([]);
    expect(savingsToGoal(emptyData(), { today: MONDAY, now: 1 })).toEqual([]);
  });
});

describe('the vault does it when it opens', () => {
  let n = 0;
  const load = async (name = `upgrade-${++n}`) => {
    const vault = new Vault({ db: new VaultDB(name), kdf: { ...KDF, memory: 64, passes: 1 }, now: () => Date.UTC(2030, 10, 4, 17) });
    await vault.init();
    return { vault, name };
  };
  const old = [settings(pay), account(), repeat()];
  const goalsIn = (vault: Vault) => [...vault.getState().data!.goal.values()].map(({ weekly }) => weekly);

  test('with a PIN, and it stays done', async () => {
    const { vault, name } = await load();
    await vault.create('135790', []);
    await vault.commit(old);
    expect(goalsIn(vault)).toEqual([]);
    vault.lock();
    await vault.unlockWithPin('135790');
    expect(goalsIn(vault)).toEqual([5000]);
    // Read back from the phone, not from memory.
    const again = (await load(name)).vault;
    await again.unlockWithPin('135790');
    expect(goalsIn(again)).toEqual([5000]);
    expect(again.getState().data!.settings.get('settings')!.weeklySavings).toBe(0);
  });

  test('with an old backup, on a new phone or over what is there', async () => {
    const { vault } = await load();
    await vault.create('135790', []);
    await vault.commit(old);
    const text = await vault.exportBackup('my backup words');
    const phone = (await load()).vault;
    await phone.restore(await phone.readBackup(text, 'my backup words'), '246802');
    expect(goalsIn(phone)).toEqual([5000]);
    const other = (await load()).vault;
    await other.create('135790', []);
    await other.restore(await other.readBackup(text, 'my backup words'));
    expect(goalsIn(other)).toEqual([5000]);
    expect(applyChanges(emptyData(), []).goal.size).toBe(0);
  });
});
