import { describe, expect, test } from 'vitest';
import { type AlertKind, alerts } from '../../src/core/alerts';
import { addDays, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { bothMine, billChanged, saidAlert, switchAlert } from '../../src/data/habits';
import type { Settings, Transaction, VaultData } from '../../src/data/model';
import { account, and, FRIDAY, makeRepeat, settings, tx, world } from '../fixtures/world';

/** Tuesday. The week started on Friday with $100.00 to spend. */
const TODAY = '2030-11-05';
const at = { today: TODAY, now: 9000 };
const all = (data: VaultData, today: ISODate = TODAY) => alerts(summarize(data, today));
const kinds = (data: VaultData, today?: ISODate) => all(data, today).map(({ kind }) => kind);
const line = (date: ISODate, cents: number, more: Partial<Transaction> = {}) => tx(date, cents, { source: 'statement', name: 'Resto Bidule', merchant: 'resto bidule', categoryId: 'eating', ...more });
const plan = (more: Partial<Settings> = {}) => world(settings(more), account());
const [fine, twin] = [line('2030-11-04', -2410), line('2030-11-04', -2410)];

describe('charged twice', () => {
  const two = and(plan(), fine, twin);

  test('same shop, same price, same day or the next', () => {
    expect(all(two)).toMatchObject([{ kind: 'twice', txs: [{ cents: -2410 }, { cents: -2410 }], tx: { cents: -2410, date: '2030-11-04' } }]);
    expect(kinds(and(plan(), fine, line('2030-11-05', -2410)))).toEqual(['twice']);
    expect(kinds(and(plan(), fine, line('2030-11-02', -2410)))).toEqual([]);
    expect(kinds(and(plan(), fine, line('2030-11-04', -2411)))).toEqual([]);
    expect(kinds(and(plan(), fine, line('2030-11-04', -2410, { merchant: 'other' })))).toEqual([]);
  });

  test('not when one of them came back, or when it is something you typed', () => {
    expect(kinds(and(two, line('2030-11-05', 2410, { kind: 'expense' })))).toEqual([]);
    expect(kinds(and(plan(), fine, tx('2030-11-04', -2410, { merchant: 'quick', source: 'quick' })))).toEqual([]);
    // That money was for something you had bought before.
    expect(kinds(and(two, line('2030-11-01', 2410, { kind: 'expense' })))).toEqual(['twice']);
  });

  test('not where it happens all the time, like a bus fare', () => {
    expect(kinds(and(two, line('2030-10-10', -2410), line('2030-10-10', -2410)))).toEqual([]);
    expect(kinds(and(two, line('2030-10-10', -2410), line('2030-10-20', -2410)))).toEqual(['twice']);
    // Another price two days before is the same habit. On the same day it's the same trouble.
    expect(kinds(and(two, line('2030-11-02', -900), line('2030-11-02', -900)))).toEqual([]);
    expect(kinds(and(two, line('2030-11-04', -900), line('2030-11-04', -900)))).toEqual(['twice']);
  });

  test('told once for a shop: the next day it does it again, you know already', () => {
    const said = and(two, ...saidAlert(two, all(two)[0]!, TODAY));
    expect(kinds(and(said, line('2030-11-05', -1500), line('2030-11-05', -1500)))).toEqual([]);
  });

  test('"both mine" is learned for that shop', () => {
    const taught = and(two, ...bothMine(two, 'resto bidule', TODAY));
    expect(kinds(taught)).toEqual([]);
    expect(kinds(and(taught, line('2030-11-05', -990), line('2030-11-05', -990)))).toEqual([]);
    expect(kinds(and(taught, line('2030-11-05', -990, { merchant: 'b' }), line('2030-11-05', -990, { merchant: 'b' })))).toEqual(['twice']);
  });

  test('two bills on one day are two bills', () => {
    const [a, b] = ['a', 'b'].map((id) => line('2030-11-04', -2410, { id, recurringId: id }));
    const bills = ['a', 'b'].map((id) => ({ kind: 'recurring' as const, id, value: makeRepeat({ id, merchant: 'resto bidule', cents: 2410, cadence: 'monthly', anchor: '2030-11-04' }) }));
    expect(kinds(and(plan(), a!, b!, ...bills))).toEqual([]);
  });
});

describe('a bill went up', () => {
  const bill = { kind: 'recurring' as const, id: 'gym', value: makeRepeat({ id: 'gym', name: 'Gym', merchant: 'gym zed', cadence: 'monthly', anchor: '2030-09-04', cents: 4000, categoryId: 'fun' }) };
  const paid = (date: ISODate, cents: number) => line(date, cents, { merchant: 'gym zed', categoryId: 'fun' });
  const before = and(plan(), bill, paid('2030-09-04', -4000), paid('2030-10-04', -4000));

  test('more than 5% and more than a dollar', () => {
    expect(all(and(before, paid('2030-11-04', -4370)))).toMatchObject([{ kind: 'raised', was: 4000, cents: 4370, repeat: { id: 'gym' } }]);
    expect(kinds(and(before, paid('2030-11-04', -4200)))).toEqual([]);
    expect(kinds(and(before, paid('2030-11-04', -3800)))).toEqual([]);
    const small = and(plan(), { ...bill, value: { ...bill.value, cents: 500, min: 500, max: 500 } }, paid('2030-10-04', -500));
    expect(kinds(and(small, paid('2030-11-04', -590)))).toEqual([]);
    expect(kinds(and(small, paid('2030-11-04', -610)))).toEqual(['raised']);
  });

  test('from now on, or only this time', () => {
    const up = and(before, paid('2030-11-04', -4370));
    const next = (data: VaultData) => summarize(data, TODAY).repeats[0]!.cents;
    const [alert] = all(up);
    const kept = and(up, ...billChanged(up, alert as never, true, at));
    expect([next(kept), kinds(kept)]).toEqual([4370, []]);
    const once = and(up, ...billChanged(up, alert as never, false, at));
    expect([next(once), kinds(once)]).toEqual([4000, []]);
  });

  test('not when you set that amount yourself, and not before you said it is a bill', () => {
    const up = and(before, paid('2030-11-04', -4370));
    expect(kinds(and(up, { ...bill, value: { ...bill.value, cents: 4370, setOn: TODAY } }))).toEqual([]);
    expect(kinds(and(up, { ...bill, value: { ...bill.value, createdAt: 999_999 } }))).toEqual([]);
  });

  test('a card\'s payment changes with what you owe', () => {
    const card = account({ id: 'card', type: 'card', balance: -90000, carried: 90000, order: 1 });
    const due = { ...bill, value: { ...bill.value, merchant: 'card-payment', debtId: 'card' } };
    const pay = (date: ISODate, cents: number) => line(date, cents, { merchant: 'card-payment', kind: 'transfer' });
    expect(kinds(and(plan(), card, due, pay('2030-10-04', -4000), pay('2030-11-04', -6000)))).toEqual([]);
  });
});

describe('a bank fee', () => {
  const fee = (date: ISODate, cents = -1095) => line(date, cents, { merchant: 'fee', name: 'Frais', categoryId: 'fees' });

  test('with what they cost you this year', () => {
    const data = and(plan(), fee('2030-01-31'), fee('2030-10-31', -500), fee('2029-12-31'));
    expect(all(data)).toMatchObject([{ kind: 'fee', cents: 500, year: 1595 }]);
  });

  test('once. An older one that shows up later says nothing', () => {
    const data = and(plan(), fee('2030-10-31'));
    const said = and(data, ...saidAlert(data, all(data)[0]!, TODAY));
    expect(kinds(said)).toEqual([]);
    expect(kinds(and(said, fee('2030-10-28')))).toEqual([]);
    expect(kinds(and(said, fee('2030-11-04')))).toEqual(['fee']);
  });

  test('another account has its own', () => {
    const data = and(plan(), account({ id: 'bmo', order: 1 }), fee('2030-10-31'));
    const said = and(data, ...saidAlert(data, all(data)[0]!, TODAY));
    const both = and(said, { ...fee('2030-10-31', -1200) }, line('2030-10-31', -700, { merchant: 'fee', accountId: 'bmo' }), line('2030-10-28', -300, { merchant: 'fee', accountId: 'bmo' }));
    expect(all(both)).toMatchObject([{ kind: 'fee', cents: 700, year: 1095 + 1200 + 700 + 300 }]);
    expect(kinds(and(both, ...saidAlert(both, all(both)[0]!, TODAY)))).toEqual([]);
  });

  test('those that became a bill still cost you: they are in the year', () => {
    const monthly = { kind: 'recurring' as const, id: 'fee', value: makeRepeat({ id: 'fee', merchant: 'fee', cents: 1500, cadence: 'monthly', anchor: '2030-09-30' }) };
    const data = and(plan(), monthly, fee('2030-09-30', -1500), fee('2030-10-30', -1500), fee('2030-11-04', -500));
    expect(all(data)).toMatchObject([{ kind: 'fee', cents: 500, year: 3500 }]);
  });
});

describe('much bigger than usual', () => {
  const calm = plan({ alertsOff: ['fast'] });
  const usual = and(calm, ...['2030-09-01', '2030-09-11', '2030-09-21', '2030-10-01'].map((date) => line(date, -2000)));

  test('three times the usual and over $50, with 4 purchases there before', () => {
    expect(all(and(usual, line('2030-11-04', -6100)))).toMatchObject([{ kind: 'big', usual: 2000, tx: { cents: -6100 } }]);
    expect(kinds(and(usual, line('2030-11-04', -5900)))).toEqual([]);
    const few = and(calm, ...['2030-09-01', '2030-09-11', '2030-09-21'].map((date) => line(date, -2000)));
    expect(kinds(and(few, line('2030-11-04', -9000)))).toEqual([]);
    const cheap = and(calm, ...['2030-09-01', '2030-09-11', '2030-09-21', '2030-10-01'].map((date) => line(date, -900)));
    expect(kinds(and(cheap, line('2030-11-04', -4900)))).toEqual([]);
  });

  test('a small one right after doesn\'t hide it', () => {
    expect(all(and(usual, line('2030-11-03', -6100), line('2030-11-04', -2000)))).toMatchObject([{ kind: 'big', usual: 2000, tx: { cents: -6100 } }]);
  });

  test('nothing about lines that are weeks old', () => {
    expect(kinds(and(usual, line('2030-10-20', -6100)))).toEqual([]);
  });

  test('a goal paid for it: you knew', () => {
    expect(kinds(and(usual, line('2030-11-04', -6100, { goal: { parts: [{ id: 'pc', cents: 6100 }] } })))).toEqual([]);
  });
});

describe('the week goes fast', () => {
  const spent = (cents: number, day: ISODate = '2030-11-02') => and(plan(), tx(day, -cents, { accountId: 'chq', createdAt: 5000 }));

  test('80% gone with 3 days or more left, and not once it is all gone', () => {
    expect(all(spent(8500))).toMatchObject([{ kind: 'fast', share: 0.85, left: 1500, daysLeft: 3 }]);
    expect(kinds(spent(7900))).toEqual([]);
    expect(kinds(spent(8500), '2030-11-06')).toEqual([]);
    expect(kinds(spent(12000))).toEqual([]);
  });

  test('once a week', () => {
    const data = spent(8500);
    const said = and(data, ...saidAlert(data, all(data)[0]!, TODAY));
    expect(kinds(said)).toEqual([]);
    const later = and(said, tx(addDays(FRIDAY, 8), -8500, { createdAt: 6000 }));
    expect(summarize(later, addDays(FRIDAY, 8)).week.over).toBe(0);
    expect(kinds(later, addDays(FRIDAY, 8))).toEqual(['fast']);
  });

  test('a small week can go fast too, an empty one can\'t', () => {
    expect(kinds(world(settings(), account({ balance: 12000 }), tx('2030-11-02', -900, { createdAt: 5000 })))).toEqual(['fast']);
    expect(kinds(world(settings(), account({ balance: 0 })))).toEqual([]);
  });
});

describe('all of them', () => {
  test('each kind can be turned off', () => {
    const data = and(plan(), fine, twin);
    const off: AlertKind[] = ['twice'];
    expect(kinds(and(data, settings({ alertsOff: off })))).toEqual([]);
    expect(kinds(and(data, settings({ alertsOff: ['fee', 'big', 'fast', 'raised'] })))).toEqual(['twice']);
    const without = and(data, ...switchAlert(data, 'twice', false, TODAY));
    expect(kinds(without)).toEqual([]);
    expect(kinds(and(without, ...switchAlert(without, 'twice', true, TODAY)))).toEqual(['twice']);
    expect(and(without, ...switchAlert(without, 'twice', false, TODAY)).settings.get('settings')!.alertsOff).toEqual(['twice']);
  });

  test('what was said is forgotten once it can\'t come up again, except what you taught it', () => {
    let data = and(plan(), fine, twin);
    data = and(data, ...bothMine(data, 'resto bidule', TODAY));
    const [other] = all(and(data, line('2030-11-04', -300, { merchant: 'b' }), line('2030-11-04', -300, { merchant: 'b' })));
    data = and(data, ...saidAlert(data, other!, TODAY));
    expect(Object.keys(data.settings.get('settings')!.said!)).toHaveLength(2);
    data = and(data, ...saidAlert(data, { kind: 'fast', key: 'fast|2031-03-07', share: 0.9, left: 100, daysLeft: 4 }, '2031-03-08'));
    expect(Object.keys(data.settings.get('settings')!.said!).sort()).toEqual(['fast|2031-03-07', 'mine|resto bidule']);
  });
});
