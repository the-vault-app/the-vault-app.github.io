import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { billMonth, monthsShown, shiftMonth } from '../../src/core/calendar';
import { addDays } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { payBill, setBalances } from '../../src/data/actions';
import { and, account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

/** Tuesday 2030-11-19. */
const TODAY = '2030-11-19';
const at = (today: string) => ({ today, now: new Date(`${today}T09:00:00`).getTime() });
const plan = settings({ target: '2031-02-06' });
const chq = (more = {}) => account({ balance: 300000, balanceDate: TODAY, ...more });
const gym = (more = {}) => repeat({ id: 'gym', name: 'Gym', merchant: 'gym zed', cadence: 'monthly', anchor: '2030-11-22', cents: 5000, from: 'you', ...more });
const loan = (owed: number) => account({ id: 'loan', name: 'Loan', type: 'loan', balance: -owed, balanceDate: TODAY, apr: 0, spendable: false, order: 2 });
const loanBill = (cents: number) => repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'biweekly', anchor: '2030-11-22', cents, from: 'you' });
const card = account({ id: 'card', type: 'card', balance: -61300, carried: 60000, balanceDate: TODAY, apr: 0, spendable: false, order: 1 });
const cardBill = repeat({ id: 'pay', name: '', merchant: 'card-payment', debtId: 'card', cadence: 'monthly', anchor: '2030-12-05', cents: 9000, from: 'you' });
const monthAt = (data: ReturnType<typeof world>, month: string, today = TODAY) => billMonth(summarize(data, today), month);
const dayOf = (month: ReturnType<typeof billMonth>, date: string) => month.days.find((day) => day.date === date)!;

describe('the page of a month', () => {
  test('starts on a Sunday and ends on a Saturday, with the days around it left empty', () => {
    const { days } = monthAt(world(plan, chq(), gym({ anchor: '2030-11-30' }), gym({ id: 'b', anchor: '2030-12-01' })), '2030-11');
    expect([days.length, days[0]!.date, days.at(-1)!.date]).toEqual([35, '2030-10-27', '2030-11-30']);
    expect(days.filter(({ inMonth }) => inMonth)).toHaveLength(30);
    // November 1 is a Friday, December 1 a Sunday.
    expect(monthAt(world(plan, chq()), '2030-12').days[0]!.date).toBe('2030-12-01');
    expect(days.filter(({ inMonth, bills }) => !inMonth && bills.length)).toEqual([]);
  });

  test('adds up each day and the month', () => {
    const month = monthAt(world(plan, chq(), gym(), gym({ id: 'phone', name: 'Phone', merchant: 'phone zed', cents: 4000 }), loan(100000), loanBill(10000)), '2030-11');
    expect(dayOf(month, '2030-11-22')).toMatchObject({ cents: 19000, look: 'due' });
    expect(dayOf(month, '2030-11-22').bills.map(({ cents }) => cents)).toEqual([10000, 5000, 4000]);
    expect(month).toMatchObject({ total: 19000, left: 19000 });
  });

  test('goes from the first month with data to a year ahead', () => {
    expect(monthsShown(summarize(world(plan, chq(), gym()), TODAY))).toEqual({ first: '2030-11', last: '2031-11' });
    expect(monthsShown(summarize(world(plan, chq(), tx('2030-08-20', -500)), TODAY)).first).toBe('2030-08');
    expect([shiftMonth('2030-11', 2), shiftMonth('2030-01', -1)]).toEqual(['2031-01', '2029-12']);
  });

  test('a year ahead still has its bills, and a debt that is gone has none', () => {
    const data = world(plan, chq(), gym(), loan(25000), loanBill(10000));
    expect(monthAt(data, '2031-11').bills.map(({ repeat: { id } }) => id)).toEqual(['gym']);
    expect(monthAt(data, '2030-12').bills.map(({ repeat: { id }, due, cents }) => [id, due, cents])).toEqual([['pay-loan', '2030-12-06', 10000], ['pay-loan', '2030-12-20', 5000], ['gym', '2030-12-22', 5000]]);
  });

  test('new card purchases are not in the total', () => {
    expect(monthAt(world(plan, chq(), card, cardBill), '2030-12')).toMatchObject({ total: 9000, left: 9000 });
  });
});

describe('days that passed', () => {
  const read = (...more: Parameters<typeof world>) =>
    world(plan, chq({ balanceDate: '2030-10-31', balanceFrom: 'statement' }), batch('2030-09-01', '2030-10-31'), gym({ anchor: '2030-10-08', from: 'found' }), ...more);

  test('are checked only when a payment proves it, also the ones from before you confirmed the bill', () => {
    const data = read(tx('2030-09-09', -5000, { merchant: 'gym zed', source: 'statement' }), tx('2030-10-08', -5100, { merchant: 'gym zed', source: 'statement' }));
    expect(monthAt(data, '2030-09')).toMatchObject({ total: 5000, left: 0, bills: [{ status: 'paid', due: '2030-09-08' }] });
    const month = monthAt(data, '2030-10');
    expect(dayOf(month, '2030-10-08')).toMatchObject({ look: 'paid', cents: 5100 });
    // November 8: no statement yet.
    expect(dayOf(monthAt(data, '2030-11'), '2030-11-08')).toMatchObject({ look: 'passed', bills: [{ status: 'assumed' }] });
    expect(monthAt(data, '2030-11').left).toBe(0);
  });

  test('what is not on the statement costs nothing', () => {
    const month = monthAt(read(), '2030-10');
    expect(dayOf(month, '2030-10-08')).toMatchObject({ look: 'missing', cents: 0, bills: [{ status: 'missing' }] });
    expect(month.total).toBe(0);
  });

  test('a bill you said is not out yet is still to come', () => {
    const start = world(plan, chq({ balanceDate: '2030-11-10' }), gym({ anchor: '2030-11-18' }));
    const data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 300000, pending: ['gym|2030-11-18'] }], at(TODAY)));
    expect(monthAt(data, '2030-11')).toMatchObject({ total: 5000, left: 5000 });
    expect(dayOf(monthAt(data, '2030-11'), '2030-11-18').look).toBe('due');
  });

  test('one paid early keeps its place, checked', () => {
    const start = world(plan, chq(), card, cardBill);
    const data = and(start, ...payBill(start, { repeatId: 'pay', due: '2030-12-05', cents: 9000, date: TODAY, inBalance: false }, at(TODAY).now));
    const month = monthAt(data, '2030-12');
    expect(dayOf(month, '2030-12-05')).toMatchObject({ look: 'paid', cents: 9000 });
    expect(month).toMatchObject({ total: 9000, left: 0 });
    expect(monthAt(data, '2030-11').bills).toEqual([]);
  });
});

test('the first day the money runs short stands out', () => {
  const month = monthAt(world(plan, chq({ balance: 7000 }), gym(), gym({ id: 'b', merchant: 'b', anchor: '2030-11-25' }), gym({ id: 'c', merchant: 'c', anchor: '2030-11-28' })), '2030-11');
  expect(['22', '25', '28'].map((day) => dayOf(month, `2030-11-${day}`).look)).toEqual(['due', 'short', 'due']);
});

test('paydays show, outside the totals', () => {
  const data = world(settings({ mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY } }), chq(), gym(), tx('2030-11-15', 79000, { kind: 'income', incomeType: 'pay' }));
  const month = monthAt(data, '2030-11');
  expect(month.days.filter(({ pay }) => pay).map(({ date, pay }) => [date, pay])).toEqual([['2030-11-15', 79000], ['2030-11-22', 80000], ['2030-11-29', 80000]]);
  expect(month.total).toBe(5000);
});

test('the months ahead hold exactly the bills the weekly number counts, and paying one early never changes a total', () => {
  const amount = fc.integer({ min: 100, max: 60000 });
  fc.assert(
    fc.property(amount, amount, fc.integer({ min: 100, max: 300000 }), fc.integer({ min: 0, max: 30 }), (a, b, owed, wait) => {
      const data = world(plan, chq(), gym({ cents: a }), loan(owed), loanBill(b), card, cardBill);
      const today = addDays(TODAY, wait);
      const summary = summarize(data, today);
      const months = Array.from({ length: 13 }, (_, i) => billMonth(summary, shiftMonth(today.slice(0, 7), i)));
      const still = months.flatMap(({ bills }) => bills).filter(({ status, due }) => status === 'due' && due <= summary.until);
      expect(still).toEqual(summary.bills.filter(({ status }) => status === 'due'));
      const { repeat: next, due, cents } = still.find((bill) => bill.repeat.id === 'gym')!;
      const paid = summarize(and(data, ...payBill(data, { repeatId: next.id, due, cents, date: today, inBalance: false }, at(today).now)), today);
      expect(months.map(({ month }) => billMonth(paid, month).total)).toEqual(months.map(({ total }) => total));
    }),
    { numRuns: 60 },
  );
});
