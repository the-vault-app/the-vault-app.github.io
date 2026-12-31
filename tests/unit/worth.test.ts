import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { perHour, worthOf, worthOfTx } from '../../src/core/worth';
import type { Settings } from '../../src/data/model';
import { account, FRIDAY, makeTx, repeat, settings, tx, world } from '../fixtures/world';

/** Monday of a week that starts with $1,200.00 for 12 weeks: $100.00 a week. */
const TODAY = '2030-11-04';
const pay = { cents: 80000, cadence: 'weekly', anchor: FRIDAY } as const;
const plan = (more: Partial<Settings> = {}, ...changes: Parameters<typeof world>) => summarize(world(settings(more), account(), ...changes), TODAY);
const hours = (more: Partial<Settings>, cents: number) => worthOf(cents, plan(more));

describe('the price in hours of work', () => {
  test('from the pay in the plan, to the closest 15 minutes', () => {
    const paid = { mode: 'pay', pay, hoursAWeek: 40 } as const;
    expect(perHour(plan(paid).settings)).toBe(2000);
    expect([8500, 14000, 6400, 2000].map((cents) => hours(paid, cents))).toEqual([{ minutes: 255 }, { minutes: 420 }, { minutes: 195 }, { minutes: 60 }]);
    expect(perHour(plan({ ...paid, pay: { ...pay, cents: 160000, cadence: 'biweekly' } }).settings)).toBe(2000);
  });

  test('without pay: the one you typed for this, or else the last one it knew', () => {
    expect(perHour(plan({ pay, hoursAWeek: 40 }).settings)).toBe(2000);
    expect(perHour(plan({ pay, hoursAWeek: 40, workPay: 100000 }).settings)).toBe(2500);
    expect(perHour(plan({ hoursAWeek: 40, workPay: 100000 }).settings)).toBe(2500);
    // Once you are paid again, that is what counts.
    expect(perHour(plan({ mode: 'pay', pay, hoursAWeek: 40, workPay: 100000 }).settings)).toBe(2000);
  });

  test('with neither, it is the share of the week, with nothing to type', () => {
    expect(plan().week.allowance).toBe(10000);
    expect(worthOf(4500, plan())).toEqual({ share: 0.45 });
    expect(worthOf(25000, plan())).toEqual({ share: 2.5 });
    expect(hours({ pay }, 4500)).toEqual({ share: 0.45 });
    expect(hours({ hoursAWeek: 40 }, 4500)).toEqual({ share: 0.45 });
  });

  test('nothing to say: turned off, no price, almost nothing, or a week with nothing in it', () => {
    expect(hours({ worthOff: true }, 4500)).toBeNull();
    expect(worthOf(0, plan())).toBeNull();
    expect(worthOf(20, plan())).toBeNull();
    expect(hours({ pay, hoursAWeek: 40 }, 100)).toBeNull();
    expect(worthOf(4500, summarize(world(settings(), account({ balance: 0 })), TODAY))).toBeNull();
  });
});

describe('on a purchase', () => {
  const bought = (more: Parameters<typeof makeTx>[2] = {}, day = '2030-11-02', cents = -4500) => makeTx(day, cents, { id: 'one', ...more });
  const said = (one: ReturnType<typeof bought>, more: Partial<Settings> = {}, ...changes: Parameters<typeof world>) => {
    const summary = plan(more, tx(one.date, one.cents, one), ...changes);
    return worthOfTx(summary.txs.find(({ id }) => id === 'one')!, summary);
  };

  test('says it, except for what you can\'t do without', () => {
    expect(said(bought())).toEqual({ share: 0.45 });
    for (const categoryId of ['groceries', 'health', 'debt', 'fees']) expect(said(bought({ categoryId }))).toBeNull();
    expect(said(bought({ kind: 'transfer' }))).toBeNull();
    expect(said(bought({}, '2030-11-02', 4500))).toBeNull();
    expect(said(bought({ source: 'adjustment' }))).toBeNull();
  });

  test('never on a bill', () => {
    const bill = repeat({ anchor: '2030-11-02', cents: 4500, categoryId: 'fun', merchant: 'gym zed' });
    expect(said(bought({ merchant: 'gym zed', source: 'statement', categoryId: 'fun' }), {}, bill)).toBeNull();
  });

  test('an older one has hours, but no share of this week', () => {
    expect(said(bought({}, '2030-10-20'))).toBeNull();
    expect(said(bought({}, '2030-10-20'), { pay, hoursAWeek: 40 })).toEqual({ minutes: 135 });
  });
});
