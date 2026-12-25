import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { addDays, diffDays, weekEndOf, weekStartOf } from '../../src/core/dates';
import { freshSettings } from '../../src/core/settings';
import { type DatedMoney, planWeek, type WeekInput } from '../../src/core/weekly';

// 2030-11-01 is a Friday: the first day of a week.
const FRIDAY = '2030-11-01';
const plan = (more: Partial<WeekInput> = {}) =>
  planWeek({ today: FRIDAY, available: 120000, spent: 0, bills: [], until: addDays(FRIDAY, 83), ...more });

describe('living off savings', () => {
  test('a new plan is twelve weeks, whatever the day you start', () => {
    for (let day = 0; day < 7; day++) {
      const today = addDays(FRIDAY, day);
      expect(diffDays(weekStartOf(today), freshSettings(today).target) + 1).toBe(12 * 7);
    }
  });

  test('shares the money evenly until the target date', () => {
    expect(plan()).toMatchObject({ start: FRIDAY, end: '2030-11-07', daysLeft: 7, allowance: 10000, safe: 10000, over: 0, short: null });
  });

  test('every known bill is set aside first', () => {
    const bills = [{ date: '2030-11-20', cents: 30000 }, { date: '2031-01-10', cents: 30000 }];
    expect(plan({ bills }).allowance).toBe(5000);
  });

  test('a bill after the target does not count', () => {
    expect(plan({ bills: [{ date: '2031-02-20', cents: 30000 }] }).allowance).toBe(10000);
  });

  test('spending takes the number down by exactly that much, the weekly amount stays', () => {
    const later = plan({ today: '2030-11-04', available: 120000 - 3550, spent: 3550 });
    expect(later).toMatchObject({ allowance: 10000, spent: 3550, safe: 6450, daysLeft: 4 });
  });

  test('going over shows how much, and spreads it over the next weeks', () => {
    const over = plan({ today: '2030-11-04', available: 120000 - 21000, spent: 21000 });
    expect(over).toMatchObject({ safe: 0, over: 11000, allowance: 10000, next: 9000 });
  });

  test('money left over raises the next weeks', () => {
    const next = plan({ today: '2030-11-08', available: 120000 - 1000 });
    expect(next.allowance).toBe(Math.floor(119000 / 11));
  });

  test('the number never goes below zero', () => {
    expect(plan({ available: -5000 })).toMatchObject({ allowance: 0, safe: 0 });
  });

  test('a refund is not spending, and cash that was never counted is not added back', () => {
    expect(plan({ available: 120000, spent: 2000, uncounted: 2000 })).toMatchObject({ allowance: 10000, safe: 8000 });
  });
});

describe('a bill that cannot be covered', () => {
  test('says which day and how much is missing', () => {
    const bills = [{ date: '2030-11-12', cents: 15000 }, { date: '2030-11-20', cents: 9000 }];
    expect(plan({ available: 20000, bills })).toMatchObject({ safe: 0, short: { date: '2030-11-20', cents: 4000 } });
  });

  test('pay that arrives in time covers it', () => {
    const bills = [{ date: '2030-11-20', cents: 24000 }];
    expect(plan({ available: 20000, bills, pay: [{ date: '2030-11-20', cents: 5000 }] }).short).toBeNull();
  });

  test('being below zero is reported even without a bill', () => {
    expect(plan({ available: -700 }).short).toEqual({ date: FRIDAY, cents: 700 });
  });
});

describe('with pay', () => {
  const pay = (first: string, cents: number, count = 12): DatedMoney[] => Array.from({ length: count }, (_, i) => ({ date: addDays(first, i * 7), cents }));

  test('a bill before the next pay limits this week', () => {
    const result = plan({ available: 30000, bills: [{ date: '2030-11-06', cents: 22000 }], pay: pay('2030-11-08', 80000) });
    expect(result.allowance).toBe(8000);
    expect(result.limit).toMatchObject({ date: '2030-11-06', weeks: 1, bills: 22000, pay: 0 });
  });

  test('pay that comes later this week does not count before it is there', () => {
    const early = { available: 4000, until: '2030-11-07', pay: [{ date: '2030-11-05', cents: 50000 }] };
    expect(plan(early).allowance).toBe(4000);
    expect(plan({ ...early, today: '2030-11-05' }).allowance).toBe(54000);
  });

  test('never more than pay minus bills and savings', () => {
    expect(plan({ available: 500000, pay: pay(FRIDAY, 80000), cap: 35000 })).toMatchObject({ allowance: 35000, capped: true });
  });

  test('savings are put away first, and not twice in the same week', () => {
    const base = { available: 10000, pay: pay('2030-11-08', 50000), until: '2030-11-07' };
    const goal = { id: 'pc', left: null, weekly: 4000 };
    expect(plan({ ...base, goals: [{ ...goal, put: 0, answered: false }] }).allowance).toBe(6000);
    expect(plan({ ...base, goals: [{ ...goal, put: 4000, answered: true }] }).allowance).toBe(10000);
  });
});

describe('always true', () => {
  const day = fc.integer({ min: 0, max: 100 });
  const money = fc.integer({ min: 0, max: 60000 });
  const list = fc.array(fc.record({ in: day, cents: money }), { maxLength: 12 });
  const dated = (items: { in: number; cents: number }[], from: string) => items.map((i) => ({ date: addDays(from, i.in), cents: i.cents }));

  test('spending exactly the number every week never misses a bill and never runs out', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400000 }), list, list, fc.integer({ min: 1, max: 14 }), fc.integer({ min: 0, max: 6 }), fc.option(money), (start, b, p, weeks, offset, cap) => {
        let today = addDays(FRIDAY, offset);
        const until = addDays(weekStartOf(today), weeks * 7 - 1);
        const bills = dated(b, today);
        const pay = dated(p, today);
        let money = start;
        const first = planWeek({ today, available: money, spent: 0, bills, pay, until, cap });
        fc.pre(!first.short);
        while (today <= until) {
          const end = weekEndOf(today);
          const open = planWeek({ today, available: money, spent: 0, bills: bills.filter((x) => x.date >= today), pay: pay.filter((x) => x.date >= today), until, cap });
          // The worst case: you spend the whole week's money on the first morning.
          money -= open.safe;
          for (let d = today; d <= end; d = addDays(d, 1)) {
            for (const x of pay) if (x.date === d) money += x.cents;
            for (const x of bills) if (x.date === d) money -= x.cents;
            if (d <= until) expect(money).toBeGreaterThanOrEqual(0);
          }
          today = addDays(end, 1);
        }
      }),
      { numRuns: 1500 },
    );
  });

  test('more money never lowers the number', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400000 }), money, list, list, (available, extra, b, p) => {
        const input = { bills: dated(b, FRIDAY), pay: dated(p, FRIDAY) };
        expect(plan({ ...input, available: available + extra }).safe).toBeGreaterThanOrEqual(plan({ ...input, available }).safe);
      }),
    );
  });

  test('spending never changes the weekly amount during the week', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400000 }), money, list, (available, spent, b) => {
        const bills = dated(b, FRIDAY).filter((x) => x.date >= '2030-11-04');
        const before = plan({ today: '2030-11-04', available, bills });
        const after = plan({ today: '2030-11-04', available: available - spent, spent, bills });
        expect(after.allowance).toBe(before.allowance);
        expect(after.safe - after.over).toBe(before.allowance - spent);
      }),
    );
  });
});
