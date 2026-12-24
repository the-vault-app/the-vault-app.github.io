import { describe, expect, test } from 'vitest';
import { addDays } from '../../src/core/dates';
import { type AccountView, summarize, type Summary } from '../../src/core/summary';
import { addLoan, addRepeat, planCardPayment, setBalances, startWith } from '../../src/data/actions';
import { and, account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

/** Friday 2030-11-22. A payment has one state, and both accounts, the week and the calendar agree on it. */
const TODAY = '2030-11-22';
const at = (today: string, hour = 9) => ({ today, now: new Date(`${today}T${String(hour).padStart(2, '0')}:00:00`).getTime() });
const four = settings({ target: '2030-12-19' });
const viewOf = (summary: Summary, id: string): AccountView => summary.accounts.find((view) => view.account.id === id)!;
const billOf = (summary: Summary, due: string) => summary.bills.find((bill) => bill.due === due);

const loan = (more = {}) => account({ id: 'loan', type: 'loan', balance: -80000, balanceDate: FRIDAY, apr: 0, spendable: false, order: 3, ...more });
const loanBill = (more = {}) => repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'monthly', anchor: TODAY, cents: 40000, from: 'you', ...more });
const card = (id: string, owed: number, more = {}) => account({ id, type: 'card', balance: -owed, carried: owed, spendable: false, order: 1, ...more });
const cardBill = (id: string, debtId: string, more = {}) => repeat({ id, name: '', merchant: 'card-payment', debtId, cadence: 'monthly', cents: 10000, from: 'you', ...more });

describe('a payment you said is not out yet', () => {
  const start = world(four, account({ balance: 30000, balanceDate: '2030-11-15' }), loan(), loanBill());
  const after = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 30000, pending: [`pay-loan|${TODAY}`] }], at(TODAY)));

  test('is still due: the bank shows what you typed and the debt has not moved', () => {
    const summary = summarize(after, TODAY);
    expect(viewOf(summary, 'chq').balance).toBe(30000);
    expect(viewOf(summary, 'loan').balance).toBe(-80000);
    expect(billOf(summary, TODAY)).toMatchObject({ status: 'late', cents: 40000 });
    expect(summary.week).toMatchObject({ safe: 0, short: { date: TODAY, cents: 10000 } });
  });

  test('counts as gone after a few days, on both sides at once', () => {
    const summary = summarize(after, '2030-11-26');
    expect(viewOf(summary, 'chq').balance).toBe(-10000);
    expect(viewOf(summary, 'loan').balance).toBe(-40000);
    expect(billOf(summary, TODAY)).toMatchObject({ status: 'assumed' });
  });

  test('leaves no "not tracked" money behind once it goes out', () => {
    const out = and(after, ...setBalances(after, [{ accountId: 'chq', cents: -10000 }], at('2030-11-23')));
    expect([...out.transaction.values()]).toEqual([]);
    const still = and(after, ...setBalances(after, [{ accountId: 'chq', cents: 30000, pending: [`pay-loan|${TODAY}`] }], at('2030-11-23')));
    expect([...still.transaction.values()]).toEqual([]);
    expect(billOf(summarize(still, '2030-11-23'), TODAY)).toMatchObject({ status: 'late' });
  });

  test('typing the card in the same go does not turn its payment into new purchases', () => {
    const data = world(four, account({ balance: 70000, balanceDate: '2030-11-15' }), card('card', 50000, { balanceDate: '2030-11-15' }), cardBill('pay', 'card', { anchor: TODAY }));
    const entries = [{ accountId: 'chq', cents: 70000, pending: [`pay|${TODAY}`] }, { accountId: 'card', cents: -50000 }];
    const typed = and(data, ...setBalances(data, entries, at(TODAY)));
    expect([...typed.transaction.values()]).toEqual([]);
    expect(viewOf(summarize(typed, TODAY), 'card').card).toEqual({ owed: 50000, carried: 50000, fresh: 0 });
  });
});

describe('a payment that is not on the statement', () => {
  test('lowers no debt', () => {
    const data = world(four, account({ balance: 30000, balanceDate: '2030-11-30', balanceFrom: 'statement' }), batch('2030-11-01', '2030-11-30'), loan(), loanBill());
    const summary = summarize(data, '2030-12-02');
    expect(viewOf(summary, 'loan').balance).toBe(-80000);
    expect(viewOf(summary, 'chq').balance).toBe(30000);
  });

  test('of the card is not taken from the bank account either', () => {
    const data = world(
      four, account({ balance: 30000, balanceDate: FRIDAY }), card('card', 50000, { balanceDate: '2030-12-01', balanceFrom: 'statement' }),
      batch('2030-11-02', '2030-12-01', 'card'), cardBill('pay', 'card', { anchor: TODAY }),
    );
    expect(viewOf(summarize(data, '2030-12-02'), 'chq').balance).toBe(30000);
  });

  test('in the last days of it is still coming, for the debt too', () => {
    const data = world(four, account({ balance: 50000, balanceDate: '2030-11-23', balanceFrom: 'statement' }), batch('2030-11-01', '2030-11-23'), loan(), loanBill());
    const summary = summarize(data, '2030-11-24');
    expect(viewOf(summary, 'chq').balance).toBe(10000);
    expect(viewOf(summary, 'loan').balance).toBe(-40000);
  });
});

test('a payment on the card statement is proof, also when you typed the bank balance after it', () => {
  const data = world(
    four, account({ balance: 30000, balanceDate: '2030-11-24' }), card('card', 40000, { balanceDate: '2030-11-23', balanceFrom: 'statement' }), cardBill('pay', 'card', { anchor: TODAY }),
    tx(TODAY, 10000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' }),
  );
  const summary = summarize(data, '2030-11-24');
  expect(billOf(summary, TODAY)).toMatchObject({ status: 'paid', cents: 10000 });
  expect(viewOf(summary, 'chq').balance).toBe(30000);
});

describe('"next payment: today"', () => {
  const due = (data: ReturnType<typeof world>) => summarize(data, TODAY);

  test('means it is not out of the balance you just typed', () => {
    const data = world(four, account({ balance: 30000, balanceDate: TODAY }));
    const plain = and(data, ...addRepeat(data, { name: 'Piano', cents: 40000, cadence: 'monthly', anchor: TODAY, categoryId: 'debt' }, at(TODAY)));
    expect(due(plain)).toMatchObject({ week: { safe: 0, short: { cents: 10000 } } });
    const loaned = and(data, ...addLoan(data, { name: 'Loan', bank: 'bmo', owed: 80000, payment: 40000, cadence: 'monthly', next: TODAY }, at(TODAY)));
    expect(due(loaned)).toMatchObject({ week: { safe: 0, short: { cents: 10000 } }, accounts: [{ balance: 30000 }, { balance: -80000 }] });
  });

  test('counts in the first setup too', () => {
    const data = world(four);
    const rows = [
      { bank: 'scotia', type: 'chequing', cents: 30000 },
      { bank: 'scotia', type: 'card', cents: -80000, payment: 40000, next: TODAY },
    ] as const;
    expect(due(and(data, ...startWith(data, rows, at(TODAY))))).toMatchObject({ week: { safe: 0, short: { cents: 10000 } }, money: { owed: 80000 } });
  });

  test('changes nothing for a balance from before', () => {
    const data = world(four, account({ balance: 30000, balanceDate: '2030-11-20' }));
    const after = and(data, ...addRepeat(data, { name: 'Piano', cents: 10000, cadence: 'monthly', anchor: TODAY, categoryId: 'debt' }, at(TODAY)));
    expect(viewOf(due(after), 'chq').balance).toBe(20000);
  });
});

describe('two cards at the same bank', () => {
  const both = world(four, account({ balance: 50000, balanceDate: '2030-11-15' }), card('a', 0), card('b', 50000, { order: 2 }), cardBill('pay-b', 'b', { anchor: TODAY }));
  const paid = (more = {}) => tx('2030-11-19', -10000, { kind: 'transfer', merchant: 'card-payment', source: 'statement', ...more });

  test('a payment goes to the card whose bill it is', () => {
    for (const more of [{ recurringId: 'pay-b' }, {}]) {
      const summary = summarize(and(both, paid(more)), '2030-11-19');
      expect(viewOf(summary, 'a').card!.owed).toBe(0);
      expect(viewOf(summary, 'b').card).toEqual({ owed: 40000, carried: 40000, fresh: 0 });
      expect(summary.money.available).toBe(40000);
    }
  });

  test('each bill takes its own payment', () => {
    const data = and(both, cardBill('pay-a', 'a', { anchor: '2030-11-20', cents: 6000 }), paid(), paid({ cents: -6000, date: '2030-11-21' }));
    const { links, txs, bills } = summarize(data, TODAY);
    expect(txs.map(({ id, cents }) => [links.get(id), cents])).toEqual([['pay-a', -6000], ['pay-b', -10000]]);
    expect(bills.find(({ due }) => due === TODAY)).toMatchObject({ status: 'paid', cents: 10000 });
  });
});

describe('changing a planned payment', () => {
  const NOV_19 = '2030-11-19';
  const accountsOf = (data: ReturnType<typeof world>, today: string) => summarize(data, today).accounts.map(({ balance, card: state }) => ({ balance, state }));
  const start = (more = {}) => world(four, account({ balance: 100000 }), card('card', 60000, { carried: 50000 }), cardBill('pay', 'card', { cents: 15000, anchor: '2030-11-05', ...more }));
  const paid = [tx('2030-11-05', -15000, { kind: 'transfer', merchant: 'card-payment', source: 'statement' }), tx('2030-11-05', 15000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' })];

  test('leaves the ones already made alone', () => {
    const data = and(start(), ...paid);
    const lower = and(data, ...planCardPayment(data, 'card', { cents: 10000, next: '2030-12-05' }, at(NOV_19)));
    expect(viewOf(summarize(lower, NOV_19), 'card').card).toEqual({ owed: 45000, carried: 35000, fresh: 10000 });
    expect(summarize(lower, NOV_19).money.available).toBe(75000);
    expect(billOf(summarize(lower, NOV_19), '2030-12-05')).toMatchObject({ cents: 10000 });
  });

  test('leaves the ones that should be out by now alone, also on another day', () => {
    const data = start();
    for (const next of ['2030-12-05', '2030-12-20']) {
      const after = and(data, ...planCardPayment(data, 'card', { cents: 10000, next }, at(NOV_19)));
      expect(accountsOf(after, NOV_19)).toEqual(accountsOf(data, NOV_19));
      expect(summarize(after, NOV_19).repeats[0]!.next).toBe(next);
    }
  });

  test('works the same after several changes, the last one wins', () => {
    let data = start();
    for (const cents of [10000, 40000, 20000]) data = and(data, ...planCardPayment(data, 'card', { cents, next: '2030-12-05' }, at(NOV_19)));
    expect(accountsOf(data, NOV_19)).toEqual(accountsOf(start(), NOV_19));
    data = and(data, ...planCardPayment(data, 'card', { cents: 5000, next: '2031-01-05' }, at('2030-12-10')));
    const { accounts } = summarize(data, '2031-01-06');
    expect(accounts[1]!.card).toEqual({ owed: 60000 - 15000 - 20000 - 5000, carried: 10000, fresh: 10000 });
  });

  test('is exact: what you pay on top covers new purchases', () => {
    // The minimum moves a little every month, so there a few dollars more are still the bill.
    const more = [tx('2030-11-05', -16500, { kind: 'transfer', merchant: 'card-payment', source: 'statement' })];
    expect(viewOf(summarize(and(start(), ...more), NOV_19), 'card').card).toEqual({ owed: 43500, carried: 35000, fresh: 8500 });
    expect(viewOf(summarize(and(start({ from: 'statement' }), ...more), NOV_19), 'card').card).toEqual({ owed: 43500, carried: 33500, fresh: 10000 });
  });
});

test('a balance typed long after a late payment holds it', () => {
  const data = world(four, account({ balance: 30000, balanceDate: TODAY, pending: [`pay-loan|${TODAY}`] }), loan(), loanBill());
  const later = addDays(TODAY, 10);
  const after = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 5000 }], at(later)));
  expect([...after.transaction.values()]).toMatchObject([{ cents: 5000 - (30000 - 40000) }]);
  expect(viewOf(summarize(after, later), 'loan').balance).toBe(-40000);
});
