import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { addDays, addMonths, type ISODate } from '../../src/core/dates';
import { minimumOf, payOff } from '../../src/core/debt';
import { nudges } from '../../src/core/nudges';
import { occurrences } from '../../src/core/schedule';
import { type AccountView, summarize, type Summary } from '../../src/core/summary';
import { editRepeat, planCardPayment } from '../../src/data/actions';
import { and, account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

// 36.5% a year is 0.1% a day, so the interest is easy to work out by hand.
const monthly = (first: ISODate) => (from: ISODate, to: ISODate) => occurrences({ cadence: 'monthly', anchor: first }, from < first ? first : from, to);
const weekly = (first: ISODate) => (from: ISODate, to: ISODate) => occurrences({ cadence: 'weekly', anchor: first }, from < first ? first : from, to);
const always = (cents: number) => () => cents;

describe('paying off a debt', () => {
  test('stops when it is gone, the last payment is only what is left', () => {
    const { payments, ends, interest } = payOff({ owed: 75500, since: FRIDAY, apr: 0, from: FRIDAY, dues: monthly('2030-11-05'), amount: always(40000) });
    expect(payments.map(({ date, cents, left }) => [date, cents, left])).toEqual([['2030-11-05', 40000, 35500], ['2030-12-05', 35500, 0]]);
    expect({ ends, interest }).toEqual({ ends: '2030-12-05', interest: 0 });
  });

  test('counts interest from the day of the balance, not from today', () => {
    const { payments, interest, ends } = payOff({ owed: 100000, since: FRIDAY, apr: 36.5, from: '2030-11-19', dues: monthly('2030-12-01'), amount: always(50000) });
    // 30 days: 30.00. Then 31 days on 530.00: 16.43. Then 31 days on 46.43: 1.44.
    expect(payments.map(({ interest: part, left }) => [part, left])).toEqual([[3000, 53000], [1643, 4643], [144, 0]]);
    expect({ interest, ends, last: payments.at(-1)!.cents }).toEqual({ interest: 4787, ends: '2031-02-01', last: 4787 });
  });

  test('a payment that does not cover the interest never ends it, and the calculation still does', () => {
    for (const cents of [700, 600]) {
      const plan = payOff({ owed: 100000, since: FRIDAY, apr: 36.5, from: FRIDAY, dues: weekly('2030-11-08'), amount: always(cents) });
      expect(plan.ends).toBeNull();
      // Two years of them are still there for the forecast.
      expect(plan.payments.filter(({ date }) => date <= addDays(FRIDAY, 104 * 7))).toHaveLength(104);
    }
  });

  test('crumbs go with the last payment instead of making one more', () => {
    const { payments } = payOff({ owed: 75400, since: FRIDAY, apr: 0, from: FRIDAY, dues: monthly('2030-11-05'), amount: always(75000) });
    expect(payments.map(({ cents }) => cents)).toEqual([75400]);
  });

  test('the minimum is 5% of what is owed, 10 dollars at least, never more than there is', () => {
    expect([180000, 15000, 700, 0].map(minimumOf)).toEqual([9000, 1000, 700, 0]);
  });

  test('always pays exactly the debt and its interest', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 900000 }), fc.integer({ min: 0, max: 3000 }), fc.integer({ min: 500, max: 300000 }), fc.integer({ min: 0, max: 40 }), (owed, rate, cents, wait) => {
        const plan = payOff({ owed, since: FRIDAY, apr: rate / 100, from: addDays(FRIDAY, wait), dues: monthly('2030-11-20'), amount: always(cents) });
        const paid = plan.payments.reduce((total, payment) => total + payment.cents, 0);
        if (plan.ends) expect(paid).toBe(owed + plan.interest);
        else expect(plan.payments.at(-1)!.left).toBeGreaterThan(0);
        expect(plan.payments.every((payment) => payment.cents > 0 && payment.left >= 0)).toBe(true);
      }),
    );
  });
});

const NOV_19 = '2030-11-19';
const at = (today: string) => ({ today, now: new Date(`${today}T09:00:00`).getTime() });
const viewOf = (summary: Summary, id: string): AccountView => summary.accounts.find((view) => view.account.id === id)!;
const debtOf = (summary: Summary, id: string) => summary.debts.find((debt) => debt.account.id === id)!;
const card = (owed: number, more = {}) => account({ id: 'card', type: 'card', balance: -owed, carried: owed, balanceDate: NOV_19, apr: 0, spendable: false, order: 1, ...more });
const cardBill = (cents: number, more = {}) => repeat({ id: 'pay', name: '', merchant: 'card-payment', debtId: 'card', cadence: 'monthly', anchor: '2030-12-05', cents, from: 'you', ...more });
const loan = (owed: number, more = {}) => account({ id: 'loan', name: 'Loan', type: 'loan', balance: -owed, balanceDate: NOV_19, apr: 0, spendable: false, order: 2, ...more });
const loanBill = (cents: number, more = {}) => repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'weekly', anchor: '2030-11-25', cents, from: 'you', ...more });
const chq = (more = {}) => account({ balance: 300000, balanceDate: NOV_19, ...more });
// Twelve weeks: until Thursday 2031-02-06.
const plan = settings({ target: '2031-02-06' });
const allowed = (cents: number) => Math.floor(cents / 12);

describe('a debt that ends', () => {
  test('is set aside once, not forever', () => {
    const summary = summarize(world(plan, chq(), card(75500), cardBill(40000)), NOV_19);
    expect(summary.bills.map(({ due, cents }) => [due, cents])).toEqual([['2030-12-05', 40000], ['2031-01-05', 35500]]);
    expect(summary.week.allowance).toBe(allowed(300000 - 75500));
    expect(summary.repeats[0]).toMatchObject({ cents: 40000, next: '2030-12-05', yearly: 75500 });
  });

  test('all of it at once is one payment', () => {
    const summary = summarize(world(plan, chq(), card(74210), cardBill(74210)), NOV_19);
    expect(summary.bills).toHaveLength(1);
    expect(summary.week.allowance).toBe(allowed(300000 - 74210));
  });

  test('makes the money last longer', () => {
    const spent = Array.from({ length: 10 }, (_, i) => tx(addDays('2030-10-01', i * 3), -5000, { source: 'statement' }));
    const known = batch('2030-10-01', '2030-10-31');
    const lasts = (cents: number) => summarize(world(plan, chq({ balance: 100000 }), card(20000), cardBill(cents), known, ...spent), NOV_19).lasts!;
    expect(lasts(20000).until).toBe(lasts(10000).until);
  });

  test('takes no more from the bank than was left, once its days have passed', () => {
    const data = world(plan, chq(), card(75500), cardBill(40000));
    const summary = summarize(data, '2031-03-01');
    expect(viewOf(summary, 'chq').balance).toBe(300000 - 75500);
    expect(viewOf(summary, 'card').card).toEqual({ owed: 0, carried: 0, fresh: 0 });
    expect(summary.repeats[0]).toMatchObject({ next: null, cents: 0, yearly: 0, missingSince: null });
    const lent = summarize(world(plan, chq(), loan(25000), loanBill(10000)), '2031-03-01');
    expect(viewOf(lent, 'chq').balance).toBe(275000);
    expect(viewOf(lent, 'loan').balance).toBe(0);
  });

  test('new purchases on the card stay out of it: their money is already set aside', () => {
    const summary = summarize(world(plan, chq(), card(60000, { carried: 50000 }), cardBill(50000)), NOV_19);
    expect(summary.bills).toHaveLength(1);
    expect(summary.week.allowance).toBe(allowed(300000 - 10000 - 50000));
  });

  test('leaves the whole pay once it is gone', () => {
    const paid = settings({ mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY } });
    const rich = chq({ balance: 900000 });
    const week = (...debts: Parameters<typeof world>) => summarize(world(paid, rich, ...debts), NOV_19).week.allowance;
    expect(week()).toBe(80000);
    expect(week(loan(0), loanBill(20000))).toBe(80000);
    // 240 left, spread over the twelve weeks that are planned.
    expect(week(loan(24000), loanBill(20000))).toBe(80000 - 2000);
    expect(week(loan(9000000), loanBill(20000))).toBe(60000);
  });
});

describe('what a debt view says', () => {
  test('when it is gone, and what it costs', () => {
    const summary = summarize(world(plan, chq(), card(100000, { apr: 36.5, balanceDate: FRIDAY }), cardBill(50000, { anchor: '2030-12-01' })), NOV_19);
    expect(debtOf(summary, 'card')).toMatchObject({ owed: 100000, payoff: { ends: '2031-02-01', interest: 4787 } });
  });

  test('without a rate it gives no date, but the payments still stop', () => {
    const summary = summarize(world(plan, chq(), card(60000, { apr: undefined }), cardBill(40000)), NOV_19);
    expect(debtOf(summary, 'card')).toMatchObject({ needsRate: true });
    expect(summary.bills.map(({ cents }) => cents)).toEqual([40000, 20000]);
  });

  test('the dearest one comes first', () => {
    const summary = summarize(world(plan, chq(), loan(10000, { apr: 5 }), card(10000, { apr: 22 }), account({ id: 'x', type: 'card', balance: 0, carried: 0, spendable: false })), NOV_19);
    expect(summary.debts.map((debt) => debt.account.id)).toEqual(['card', 'loan']);
    expect(debtOf(summary, 'loan')).toMatchObject({ repeat: null, payoff: null });
  });
});

describe('the same money on a debt instead', () => {
  const see = (...debt: Parameters<typeof world>) => summarize(world(plan, chq(), ...debt), NOV_19).debts[0]!;

  test('each payment takes the weeks that passed since the one before', () => {
    const debt = see(card(120000), cardBill(10000));
    expect(debt.payoff!.ends).toBe('2031-11-05');
    const faster = debt.faster(5000)!;
    // Two weeks until Dec 5, then 4, 5 and 4 weeks.
    expect(faster.payments.map(({ date, cents }) => [date, cents])).toEqual([['2030-12-05', 20000], ['2031-01-05', 30000], ['2031-02-05', 35000], ['2031-03-05', 30000], ['2031-04-05', 5000]]);
    expect(faster.ends).toBe('2031-04-05');
  });

  test('less interest too, and nothing changes in the plan itself', () => {
    const debt = see(card(120000, { apr: 20 }), cardBill(10000));
    const before = debt.payoff!.interest;
    expect(debt.faster(2000)!.interest).toBeLessThan(before);
    expect(debt.payoff!.interest).toBe(before);
    expect(debt.faster(0)).toEqual(debt.payoff);
  });

  test('says nothing about a debt without a payment, or one that never ends', () => {
    expect(see(card(120000, { apr: 20 })).faster(2000)).toBeNull();
    expect(see(loan(900000, { apr: 40 }), loanBill(1000)).faster(2000)).toBeNull();
  });
});

describe('only the minimum', () => {
  test('shrinks as the debt does', () => {
    const summary = summarize(world(plan, chq(), card(200000), cardBill(10000, { from: 'statement' })), NOV_19);
    expect(summary.bills.map(({ cents }) => cents)).toEqual([10000, 9500, 9025]);
    expect(debtOf(summary, 'card').payoff!.ends).not.toBeNull();
  });

  test('goes out without moving the week, month after month', () => {
    const data = world(plan, chq(), card(200000, { apr: 22 }), cardBill(10000, { from: 'statement' }));
    // Thursday Dec 5 and Sunday Jan 5 are payment days.
    for (const [before, after] of [['2030-12-04', '2030-12-05'], ['2031-01-04', '2031-01-05']] as const) {
      expect(summarize(data, after).week.allowance).toBe(summarize(data, before).week.allowance);
    }
  });

  test('of a chosen payment stays the same, whatever was paid before', () => {
    const paid = [tx('2030-11-18', -30000, { recurringId: 'pay-loan' }), tx('2030-11-11', -10000, { recurringId: 'pay-loan' })];
    const data = world(plan, chq({ balanceDate: FRIDAY }), loan(500000, { balanceDate: FRIDAY }), loanBill(10000, { anchor: '2030-11-04', setOn: FRIDAY }), ...paid);
    expect(summarize(data, NOV_19).bills.filter(({ status }) => status === 'due').every(({ cents }) => cents === 10000)).toBe(true);
  });
});

describe("the bank's minimum", () => {
  const asked = (planned: number, more = {}, extra: Parameters<typeof world> = []) =>
    summarize(world(plan, chq(), card(100000, { carried: 20000, minPayment: 5000, dueDate: '2030-12-05', ...more }), cardBill(planned), ...extra), NOV_19);

  test('is about the whole payment, new purchases included', () => {
    expect(asked(2000).bills[0]).toMatchObject({ cents: 2000 });
  });

  test('wins over a smaller plan, for that date only', () => {
    const summary = asked(2000, { carried: 98000 });
    expect(summary.bills.slice(0, 2).map(({ cents }) => cents)).toEqual([3000, 2000]);
    expect(debtOf(summary, 'card')).toMatchObject({ raised: { due: '2030-12-05', asked: 5000 } });
  });

  test('counts what you already paid since that statement', () => {
    const early = tx(NOV_19, 4000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'adjustment', createdAt: 5000 });
    const summary = asked(2000, { carried: 100000, balanceDate: '2030-11-10' }, [early]);
    expect(summary.bills.find(({ status }) => status === 'due')).toMatchObject({ cents: 2000 });
  });

  test('from an older statement says nothing about the next payment', () => {
    expect(asked(2000, { carried: 100000, dueDate: '2030-11-05' }).bills[0]).toMatchObject({ cents: 2000 });
  });

  test('is said once on Home', () => {
    const told = (more = {}) => {
      const data = world(settings({ target: '2031-02-06', checkedWeek: '2030-11-15', lastBackupAt: at(NOV_19).now, snoozed: { import: '2031-01-01' }, ...more }), chq(), card(100000, { minPayment: 5000, dueDate: '2030-12-05' }), cardBill(2000));
      return nudges(data, summarize(data, NOV_19), at(NOV_19).now).map(({ id }) => id);
    };
    expect(told()).toEqual(['minimum']);
    expect(told({ snoozed: { import: '2031-01-01', minimum: '2030-12-06' } })).toEqual([]);
  });
});

describe('all of it', () => {
  test('clears the old debt with its interest, and leaves the new purchases', () => {
    // 700 old at 0.1% a day since Nov 1: by Dec 5 that is 23.80.
    const base = world(plan, chq(), card(80000, { carried: 70000, apr: 36.5, balanceDate: FRIDAY }));
    const data = and(base, ...planCardPayment(base, 'card', { cents: 72380, next: '2030-12-05' }, at(NOV_19)));
    expect(debtOf(summarize(data, NOV_19), 'card').payoff).toMatchObject({ ends: '2030-12-05', interest: 2380, payments: [{ cents: 72380 }] });
    const after = summarize(data, '2030-12-06');
    expect(after.money.newOnCards).toBe(10000);
    expect(after.repeats[0]).toMatchObject({ next: null });
    // The interest shows up on the next statement. It was paid already.
    const billed = summarize(and(data, tx('2030-12-06', -2380, { accountId: 'card', merchant: 'interest', source: 'statement' })), '2030-12-07');
    expect(viewOf(billed, 'card').card).toEqual({ owed: 10000, carried: 0, fresh: 10000 });
  });
});

describe('changing a loan payment', () => {
  test('changes the amount and nothing else', () => {
    // 1,000 without interest, every Monday. From 80 to 100: four payments before the four weeks are over.
    const data = world(settings({ target: '2030-12-12' }), chq({ balance: 80000, balanceDate: '2030-11-15' }), loan(100000, { balanceDate: '2030-11-15' }), loanBill(8000, { anchor: '2030-11-18' }));
    const after = and(data, ...editRepeat(data, 'pay-loan', { cents: 10000 }, at('2030-11-15')));
    const summary = summarize(after, '2030-11-15');
    expect(summary.bills.map(({ due, cents }) => [due, cents])).toEqual(['2030-11-18', '2030-11-25', '2030-12-02', '2030-12-09'].map((due) => [due, 10000]));
    expect(summary.week.allowance).toBe(10000);
  });
});

test('several debts at once never take more from the bank than was owed', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 200000 }), fc.integer({ min: 0, max: 200000 }), fc.integer({ min: 1000, max: 60000 }), fc.integer({ min: 1000, max: 60000 }), fc.integer({ min: 0, max: 14 }), (a, b, payA, payB, months) => {
      const data = world(plan, chq({ balance: 5000000 }), card(a), cardBill(payA), loan(b), loanBill(payB));
      const summary = summarize(data, addMonths(NOV_19, months));
      const left = viewOf(summary, 'card').card!.owed - viewOf(summary, 'loan').balance;
      expect(5000000 - viewOf(summary, 'chq').balance).toBe(a + b - left);
    }),
    { numRuns: 60 },
  );
});

test('trying out payments never makes or loses a cent, and a payment day never moves the week', () => {
  const input = fc.record({ owed: fc.integer({ min: 100, max: 400000 }), fresh: fc.integer({ min: 0, max: 50000 }), apr: fc.integer({ min: 0, max: 2999 }), first: fc.integer({ min: 100, max: 90000 }), then: fc.integer({ min: 100, max: 90000 }), day: fc.integer({ min: 0, max: 130 }) });
  fc.assert(
    fc.property(input, ({ owed, fresh, apr, first, then, day }) => {
      const data = world(plan, chq({ balance: 2000000 }), card(owed + fresh, { carried: owed, apr: apr / 100 }), cardBill(first));
      const today = addDays(NOV_19, day);
      const seen = ({ accounts, money }: Summary) => ({ money, accounts: accounts.map(({ balance, card: state }) => ({ balance, state })) });
      const before = summarize(data, today);
      const next = before.repeats[0]!.next;
      if (next) expect(seen(summarize(and(data, ...planCardPayment(data, 'card', { cents: then, next }, at(today))), today))).toEqual(seen(before));
      const tomorrow = summarize(data, addDays(today, 1));
      // Rounding the interest can move it by a cent.
      if (tomorrow.week.start === before.week.start) expect(Math.abs(tomorrow.week.allowance - before.week.allowance)).toBeLessThanOrEqual(1);
    }),
    { numRuns: 150 },
  );
});
