import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { summarize, type Summary } from '../../src/core/summary';
import { addAccount, editRepeat, payBill, planCardPayment } from '../../src/data/actions';
import type { VaultData } from '../../src/data/model';
import { type DebtDraft, paymentRange, paymentStops, planDebt } from '../../src/data/planner';
import { and, account, FRIDAY, repeat, settings, world } from '../fixtures/world';

const NOV_19 = '2030-11-19';
const DEC_5 = '2030-12-05';
const at = (today: string) => ({ today, now: new Date(`${today}T09:00:00`).getTime() });
const plan = settings({ target: '2031-02-06' });
const chq = (more = {}) => account({ balance: 500000, balanceDate: NOV_19, ...more });
const card = (owed: number, more = {}) => account({ id: 'card', type: 'card', balance: -owed, carried: owed, balanceDate: NOV_19, apr: 0, spendable: false, order: 1, ...more });
const cardBill = (cents: number, more = {}) => repeat({ id: 'pay', name: '', merchant: 'card-payment', debtId: 'card', cadence: 'monthly', anchor: DEC_5, day: 5, cents, from: 'you', ...more });
const loan = (owed: number, more = {}) => account({ id: 'loan', type: 'loan', name: 'Loan', balance: -owed, balanceDate: NOV_19, apr: 0, spendable: false, order: 2, ...more });
const loanBill = (cents: number, more = {}) => repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'biweekly', anchor: '2030-11-22', cents, from: 'you', ...more });

const debtOf = (summary: Summary, id: string) => summary.debts.find(({ account }) => account.id === id)!;
const after = (data: VaultData, id: string, draft: DebtDraft) => and(data, ...planDebt(data, id, draft, at(NOV_19)));

describe('the amounts the slider stops at', () => {
  test('go from the least to all of it, in rounder steps as they grow', () => {
    const stops = paymentStops(3711, 75012);
    expect(stops.slice(0, 4)).toEqual([3711, 4000, 4500, 5000]);
    expect(stops.slice(-3)).toEqual([72500, 75000, 75012]);
  });

  test('always include what you pay now, to the cent', () => {
    expect(paymentStops(3000, 620000, 8317)).toContain(8317);
  });

  test('a debt smaller than the minimum has one: all of it', () => {
    expect(paymentStops(800, 800)).toEqual([800]);
  });

  test('only ever go up, each one a step you can feel', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 3_000_000 }), fc.integer({ min: 0, max: 3_000_000 }), (least, more, keep) => {
        const all = least + more;
        const stops = paymentStops(least, all, keep);
        expect(stops[0]).toBe(least);
        expect(stops.at(-1)).toBe(all);
        expect(stops.every((stop, i) => i === 0 || stop > stops[i - 1]!)).toBe(true);
        expect(stops.length).toBeLessThan(220);
        if (keep >= least && keep <= all) expect(stops).toContain(keep);
      }),
    );
  });
});

describe('from the least you can pay to all of it', () => {
  test('a card: 5% now, or everything with its interest up to that day', () => {
    // 700 at 0.1% a day for the 16 days until Dec 5: 11.20.
    const data = world(plan, chq(), card(70000, { apr: 36.5 }), cardBill(9000));
    const range = paymentRange(data, 'card', { next: DEC_5 }, at(NOV_19))!;
    expect(range).toEqual({ least: 3500, all: 71120 });
    expect(debtOf(summarize(after(data, 'card', { cents: range.all, next: DEC_5 }), NOV_19), 'card').payoff).toMatchObject({ ends: DEC_5, payments: [{ cents: 71120 }] });
  });

  test('a card without a planned payment has one too', () => {
    const data = world(plan, chq(), card(70000));
    expect(paymentRange(data, 'card', { next: DEC_5 }, at(NOV_19))).toEqual({ least: 3500, all: 70000 });
  });

  test('what the statement asks goes first', () => {
    const data = world(plan, chq(), card(70000, { minPayment: 5200, dueDate: DEC_5 }), cardBill(9000));
    expect(paymentRange(data, 'card', { next: DEC_5 }, at(NOV_19))!.least).toBe(5200);
  });

  test('a loan: about its interest, never more than you pay now', () => {
    // 1,000 at 0.1% a day for 3 days is 3.00. Below 5 dollars makes no sense.
    const small = world(plan, chq(), loan(100000, { apr: 36.5 }), loanBill(8000));
    expect(paymentRange(small, 'loan', {}, at(NOV_19))).toEqual({ least: 500, all: 100300 });
    const big = world(plan, chq(), loan(1000000, { apr: 36.5 }), loanBill(2000));
    expect(paymentRange(big, 'loan', {}, at(NOV_19))!.least).toBe(2000);
  });

  test('nothing to choose for a loan without a payment, or a debt that is gone', () => {
    expect(paymentRange(world(plan, chq(), loan(100000)), 'loan', {}, at(NOV_19))).toBeNull();
    expect(paymentRange(world(plan, chq(), card(0)), 'card', { next: DEC_5 }, at(NOV_19))).toBeNull();
  });
});

describe('saving a plan', () => {
  test('a loan keeps its rhythm, its dates, its account and its name', () => {
    const data = world(plan, chq(), account({ id: 'bmo', bank: 'bmo', balance: 9000 }), loan(100000), loanBill(8000, { accountId: 'bmo' }));
    const { earlier, setOn, plannedOn, min, max, ...rest } = after(data, 'loan', { cents: 12000 }).recurring.get('pay-loan')!;
    const { min: oldMin, max: oldMax, ...before } = data.recurring.get('pay-loan')!;
    expect(rest).toEqual({ ...before, cents: 12000 });
    expect([oldMin, oldMax, min, max, setOn, plannedOn]).toEqual([8000, 8000, 8000, 12000, NOV_19, NOV_19]);
    void earlier;
  });

  test('the same plan again changes nothing at all', () => {
    const data = world(plan, chq(), card(70000), cardBill(9000, { accountId: 'chq' }), loan(100000), loanBill(8000));
    expect(planDebt(data, 'card', { cents: 9000, next: DEC_5, payFrom: 'chq' }, at(NOV_19))).toEqual([]);
    expect(planDebt(data, 'loan', { cents: 8000 }, at(NOV_19))).toEqual([]);
    const least = world(plan, chq(), card(70000), cardBill(3500, { accountId: 'chq', from: 'statement' }));
    expect(planDebt(least, 'card', { cents: 3500, minimum: true, next: DEC_5, payFrom: 'chq' }, at(NOV_19))).toEqual([]);
  });

  test('only the minimum shrinks month after month, and a new choice stops that', () => {
    const data = world(plan, chq(), card(200000), cardBill(30000));
    const least = after(data, 'card', { cents: 10000, minimum: true, next: DEC_5 });
    expect(summarize(least, NOV_19).bills.map(({ cents }) => cents)).toEqual([10000, 9500, 9025]);
    expect(debtOf(summarize(least, NOV_19), 'card').plan).toEqual({ cents: 10000, minimum: true });
    const chosen = after(least, 'card', { cents: 15000, next: DEC_5 });
    expect(summarize(chosen, NOV_19).bills.map(({ cents }) => cents)).toEqual([15000, 15000, 15000]);
    expect(debtOf(summarize(chosen, NOV_19), 'card').plan).toEqual({ cents: 15000, minimum: false });
  });

  test('the minimum starts at what the statement asks', () => {
    const data = world(plan, chq(), card(200000, { minPayment: 12300, dueDate: DEC_5 }), cardBill(30000));
    expect(summarize(after(data, 'card', { cents: 12300, minimum: true, next: DEC_5 }), NOV_19).bills.map(({ cents }) => cents)).toEqual([12300, 9385, 8916]);
  });

  test('a rate you add goes to the account, and then there is an end', () => {
    const data = world(plan, chq(), card(70000, { apr: undefined }), cardBill(9000));
    expect(debtOf(summarize(data, NOV_19), 'card')).toMatchObject({ needsRate: true });
    const summary = summarize(after(data, 'card', { cents: 9000, next: DEC_5, apr: 19.99 }), NOV_19);
    expect(debtOf(summary, 'card')).toMatchObject({ needsRate: false, account: { apr: 19.99 } });
    expect(debtOf(summary, 'card').payoff!.interest).toBeGreaterThan(0);
  });

  test('a payment that does not even cover the interest never ends', () => {
    const data = world(plan, chq(), loan(1000000, { apr: 36.5 }), loanBill(20000));
    expect(debtOf(summarize(after(data, 'loan', { cents: 10000 }), NOV_19), 'loan').payoff!.ends).toBeNull();
  });
});

describe('a payment you already made stays the way it was', () => {
  test('paid early, then a new plan: only the ones after it change', () => {
    // 600 of old debt and 300 of new purchases. 400 goes out 16 days early.
    const start = world(plan, chq(), card(90000, { carried: 60000 }), cardBill(40000));
    const data = and(start, ...payBill(start, { repeatId: 'pay', due: DEC_5, cents: 40000, date: NOV_19, inBalance: false }, at(NOV_19).now));
    const before = summarize(data, NOV_19);
    expect(before.money).toMatchObject({ accounts: 460000, newOnCards: 30000 });
    for (const draft of [{ cents: 6000 }, { cents: 15000 }, { cents: 1000, minimum: true }]) {
      const summary = summarize(after(data, 'card', draft), NOV_19);
      expect(summary.money).toEqual(before.money);
      expect(debtOf(summary, 'card').next!.date).toBe('2031-01-05');
      expect(summary.bills.map(({ due, status }) => [due, status])).toEqual([[  '2031-01-05', 'due'], ['2031-02-05', 'due']]);
    }
  });

  test('out today, then a new plan: today stays', () => {
    const data = world(plan, chq({ balanceDate: FRIDAY }), card(70000, { balanceDate: FRIDAY }), cardBill(9000));
    const before = summarize(data, DEC_5);
    expect(before.money).toMatchObject({ accounts: 491000, owed: 61000 });
    for (const draft of [{ cents: 3000 }, { cents: 1000, minimum: true }]) {
      const summary = summarize(and(data, ...planDebt(data, 'card', draft, at(DEC_5))), DEC_5);
      expect(summary.money).toEqual(before.money);
      expect(debtOf(summary, 'card').next!.date).toBe('2031-01-05');
    }
  });

  test('the same goes for a loan, from the planner or from the bill itself', () => {
    const data = world(plan, chq({ balanceDate: FRIDAY }), loan(100000, { balanceDate: FRIDAY }), loanBill(8000));
    const today = '2030-11-22';
    const before = summarize(data, today);
    expect(debtOf(before, 'loan').owed).toBe(92000);
    for (const changes of [planDebt(data, 'loan', { cents: 12000 }, at(today)), editRepeat(data, 'pay-loan', { cents: 12000 }, at(today))]) {
      const summary = summarize(and(data, ...changes), today);
      expect(summary.money).toEqual(before.money);
      expect(debtOf(summary, 'loan')).toMatchObject({ owed: 92000, next: { date: '2030-12-06', cents: 12000 } });
    }
  });

  test('one that is due today but not out yet does change', () => {
    const start = world(plan, chq({ balanceDate: DEC_5 }), card(70000, { balanceDate: DEC_5 }));
    const data = and(start, ...planCardPayment(start, 'card', { cents: 9000, next: DEC_5 }, at(DEC_5)));
    expect(summarize(data, DEC_5).bills[0]).toMatchObject({ due: DEC_5, cents: 9000, status: 'late' });
    expect(summarize(and(data, ...planDebt(data, 'card', { cents: 5000 }, at(DEC_5))), DEC_5).bills[0]).toMatchObject({ due: DEC_5, cents: 5000, status: 'late' });
  });
});

describe('what a debt shows', () => {
  test('the whole balance, the old part, the plan and the next payment', () => {
    const data = world(plan, chq(), card(80000, { carried: 70000, apr: 36.5 }), cardBill(9000));
    expect(debtOf(summarize(data, NOV_19), 'card')).toMatchObject({ whole: 80000, owed: 70000, plan: { cents: 9000, minimum: false }, next: { date: DEC_5, cents: 9000, interest: 1120 } });
  });

  test('without a payment there is no plan', () => {
    const base = world(plan, chq());
    const data = and(base, ...addAccount(base, { bank: 'bmo', type: 'card', cents: -5000 }, at(NOV_19)));
    expect(summarize(data, NOV_19).debts[0]).toMatchObject({ whole: 5000, plan: null, next: null, payoff: null });
  });
});

test('whatever you pick, no cent is made or lost, and more each month never ends later', () => {
  fc.assert(
    fc.property(fc.integer({ min: 2000, max: 400_000 }), fc.integer({ min: 0, max: 30 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 }), fc.boolean(), (owed, apr, a, b, isCard) => {
      const data = isCard ? world(plan, chq(), card(owed, { apr }), cardBill(3000)) : world(plan, chq(), loan(owed, { apr }), loanBill(3000));
      const id = isCard ? 'card' : 'loan';
      const next = isCard ? { next: DEC_5 } : {};
      const before = summarize(data, NOV_19);
      const { least, all } = paymentRange(data, id, next, at(NOV_19))!;
      const stops = paymentStops(least, all, 3000);
      const pick = (share: number) => stops[Math.round((share / 100) * (stops.length - 1))]!;
      const try_ = (cents: number) => summarize(after(data, id, { cents, ...next }), NOV_19);
      const [less, more] = [try_(pick(Math.min(a, b))), try_(pick(Math.max(a, b)))];
      for (const summary of [less, more]) {
        expect(summary.money).toEqual(before.money);
        const { payoff, owed: left } = debtOf(summary, id);
        if (payoff!.ends) expect(payoff!.payments.reduce((total, { cents }) => total + cents, 0)).toBe(left + payoff!.interest);
      }
      const end = (summary: Summary) => debtOf(summary, id).payoff!.ends ?? '9999';
      expect(end(more) <= end(less)).toBe(true);
    }),
    { numRuns: 60 },
  );
});

test('a plan for the card made the old way still works', () => {
  const data = world(plan, chq({ balanceDate: FRIDAY }), card(70000));
  expect(summarize(and(data, ...planCardPayment(data, 'card', { cents: 9000, next: DEC_5 }, at(NOV_19))), NOV_19).bills[0]).toMatchObject({ due: DEC_5, cents: 9000 });
});
