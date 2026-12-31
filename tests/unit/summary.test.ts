import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { savingsToGoal } from '../../src/data/upgrade';
import { account, and, batch, FRIDAY, makeTx, repeat, settings, snapshot, tx, world, world as fresh } from '../fixtures/world';

const MONDAY = '2030-11-04';
const card = (more = {}) => account({ id: 'card', type: 'card', balance: -180000, carried: 180000, spendable: false, order: 1, ...more });
const viewOf = (summary: ReturnType<typeof summarize>, id: string) => summary.accounts.find((view) => view.account.id === id)!;

describe('what counts as money you can spend', () => {
  test('chequing counts. TFSA, old card debt and loans do not', () => {
    const data = world(settings(), account(), card(), account({ id: 'tfsa', type: 'tfsa', balance: 500000, spendable: false }), account({ id: 'loan', type: 'loan', balance: -700000, spendable: false }));
    const { week, money } = summarize(data, FRIDAY);
    expect(money).toMatchObject({ accounts: 120000, newOnCards: 0, available: 120000, tfsa: 500000 });
    expect(week).toMatchObject({ allowance: 10000, safe: 10000 });
  });

  test('a new card purchase counts right away', () => {
    const { week, money } = summarize(world(settings(), account(), card(), tx(MONDAY, -4000, { accountId: 'card' })), MONDAY);
    expect(money.available).toBe(116000);
    expect(week).toMatchObject({ allowance: 10000, spent: 4000, safe: 6000 });
  });

  test('money you never want to touch is left out', () => {
    expect(summarize(world(settings({ cushion: 24000 }), account()), FRIDAY).week.allowance).toBe(8000);
  });

  test('cash counts, but never below zero', () => {
    const wallet = account({ id: 'cash', type: 'cash', bank: 'other', balance: 1500, order: 2 });
    const { week, money, accounts } = summarize(world(settings(), account(), wallet, tx(MONDAY, -2500, { accountId: 'cash' })), MONDAY);
    expect(money.available).toBe(120000);
    expect(accounts.find((view) => view.account.id === 'cash')!.balance).toBe(0);
    // The 15 you had counts in the week's start, the 10 you didn't have is only taken off this week.
    expect(week).toMatchObject({ base: 121500, spent: 2500 });
  });

  test('purchases already swallowed by the typed card debt are not added back', () => {
    const data = world(settings(), account({ balanceDate: MONDAY }), card({ balanceDate: MONDAY }), tx('2030-11-02', -5000, { accountId: 'card', source: 'statement' }));
    expect(summarize(data, MONDAY).week).toMatchObject({ base: 120000, spent: 5000 });
  });

  test('an empty vault gives zero, not an error', () => {
    expect(summarize(world(settings()), FRIDAY)).toMatchObject({ week: { safe: 0, short: null }, pace: null, lasts: null, suggestions: [] });
    expect(summarize(world(), FRIDAY).week.safe).toBe(0);
  });
});

describe('bills', () => {
  test('are set aside until the target, and are not spending', () => {
    // Nov 8, 22, Dec 6, 20, Jan 3, 17: six payments before the target
    const { week, bills } = summarize(world(settings(), account(), repeat()), MONDAY);
    expect(week.allowance).toBe((120000 - 6 * 15000) / 12);
    expect(bills[0]).toMatchObject({ due: '2030-11-08', cents: 15000, status: 'due' });
  });

  test('count as paid once their day has passed, and the weekly amount does not move', () => {
    const data = world(settings(), account(), repeat({ anchor: '2030-11-02' }));
    const before = summarize(data, FRIDAY);
    const after = summarize(data, MONDAY);
    expect(viewOf(after, 'chq')).toMatchObject({ balance: 105000, estimated: true });
    expect(after.week).toMatchObject({ allowance: before.week.allowance, spent: 0 });
    expect(after.bills[0]).toMatchObject({ due: '2030-11-02', status: 'assumed' });
  });

  test('the real payment takes the place of the assumed one', () => {
    const data = world(settings(), account(), repeat({ anchor: '2030-11-02' }), tx('2030-11-04', -15100, { merchant: 'pret zed', source: 'statement' }));
    const { accounts, week, bills } = summarize(data, MONDAY);
    expect(accounts[0]!.balance).toBe(104900);
    expect(week.spent).toBe(0);
    expect(bills[0]).toMatchObject({ status: 'paid', cents: 15100 });
  });

  test('a balance typed today already holds today\'s bill, unless you say it was not taken yet', () => {
    const due = repeat({ anchor: FRIDAY });
    const taken = summarize(world(settings(), account(), due), FRIDAY);
    const waiting = summarize(world(settings(), account({ pending: [`piano|${FRIDAY}`] }), due), FRIDAY);
    expect([viewOf(taken, 'chq').balance, viewOf(waiting, 'chq').balance]).toEqual([120000, 120000]);
    expect(waiting.week.allowance).toBe(taken.week.allowance - 15000 / 12);
  });

  test('a payment due in the last days of a statement but not on it is still coming', () => {
    const data = world(settings(), account({ balanceFrom: 'statement', balanceDate: '2030-11-30' }), repeat({ cadence: 'monthly', anchor: '2030-10-30', day: 30 }));
    expect(viewOf(summarize(data, '2030-12-02'), 'chq').balance).toBe(105000);
  });

  test('a bill added by hand is never assumed before its first date', () => {
    const data = world(settings(), account({ balanceFrom: 'statement', balanceDate: '2030-10-31' }), repeat({ from: 'you', merchant: undefined, cadence: 'monthly', anchor: '2030-11-30' }));
    expect(viewOf(summarize(data, MONDAY), 'chq').balance).toBe(120000);
  });

  test('paid by card, they become a new card purchase', () => {
    const data = world(settings(), account(), card(), repeat({ accountId: 'card', anchor: '2030-11-02' }));
    expect(summarize(data, MONDAY).money).toMatchObject({ accounts: 120000, newOnCards: 15000, available: 105000 });
  });

  test('the amount follows what was really paid last', () => {
    const paid = [tx('2030-10-25', -15000, { merchant: 'pret zed', source: 'statement' }), tx('2030-11-08', -16500, { merchant: 'pret zed', source: 'statement' })];
    const { repeats } = summarize(world(settings(), account(), repeat({ setOn: FRIDAY }), ...paid), '2030-11-09');
    expect(repeats[0]).toMatchObject({ cents: 16500, next: '2030-11-22', yearly: 16500 * 26 });
    // Unless you set the amount yourself after that.
    expect(summarize(world(settings(), account(), repeat({ setOn: '2030-11-09', cents: 20000 }), ...paid), '2030-11-09').repeats[0]!.cents).toBe(20000);
  });

  test('says when a bill stopped showing up on the statements', () => {
    const gone = world(settings(), account({ balanceDate: '2030-12-31', balanceFrom: 'statement' }), batch('2030-10-01', '2030-12-31'), repeat(), tx('2030-10-25', -15000, { merchant: 'pret zed' }));
    expect(summarize(gone, '2031-01-02').repeats[0]!.missingSince).toBe('2030-11-08');
    expect(summarize(world(settings(), account(), repeat()), MONDAY).repeats[0]!.missingSince).toBeNull();
  });
});

describe('credit card', () => {
  const bill = repeat({ id: 'pay-card', merchant: 'card-payment', debtId: 'card', cadence: 'monthly', anchor: '2030-11-12', cents: 9000, from: 'statement' });

  test('only the monthly payment is a bill, and it brings the old debt down', () => {
    const data = world(settings(), account(), card(), bill);
    const { week, accounts } = summarize(data, '2030-11-13');
    // The minimum shrinks with the debt: 5% of 1,710.00, then of 1,624.50.
    expect(week.allowance).toBe(Math.floor((120000 - 9000 - 8550 - Math.round(162450 * 0.05)) / 11));
    expect(accounts.find((view) => view.account.id === 'card')!.card).toEqual({ owed: 171000, carried: 171000, fresh: 0 });
  });

  test('a payment seen only on the bank statement still lowers the card', () => {
    const data = world(settings(), account(), card(), tx('2030-11-02', -4000, { accountId: 'card' }), tx(MONDAY, -10000, { kind: 'transfer', merchant: 'card-payment', source: 'statement' }));
    const { accounts, money, week } = summarize(data, MONDAY);
    expect(accounts.find((view) => view.account.id === 'card')!.card).toEqual({ owed: 174000, carried: 174000, fresh: 0 });
    expect(money.available).toBe(110000);
    expect(week.spent).toBe(4000);
  });

  test('a payment seen only on the card statement still lowers the bank account', () => {
    const data = world(settings(), account(), card(), tx(MONDAY, 10000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' }));
    expect(viewOf(summarize(data, MONDAY), 'chq').balance).toBe(110000);
  });

  test('a payment seen on both sides counts once', () => {
    const data = world(
      settings(), account(), card(),
      tx(MONDAY, -10000, { kind: 'transfer', merchant: 'card-payment', source: 'statement' }),
      tx('2030-11-05', 10000, { accountId: 'card', kind: 'transfer', merchant: 'card-payment', source: 'statement' }),
    );
    const summary = summarize(data, '2030-11-06');
    expect(viewOf(summary, 'chq').balance).toBe(110000);
    expect(viewOf(summary, 'card').card!.owed).toBe(170000);
  });

  test('card interest joins the old debt and is not this week\'s spending', () => {
    const data = world(settings(), account(), card(), tx(MONDAY, -3000, { accountId: 'card', merchant: 'interest', categoryId: 'fees' }));
    expect(summarize(data, MONDAY)).toMatchObject({ week: { spent: 0, allowance: 10000 }, money: { owed: 183000 } });
  });
});

describe('a bill you typed by hand', () => {
  const paid = ['2030-10-04', '2030-10-18', '2030-11-01'].map((date) => tx(date, -15000, { merchant: 'pret zed', name: 'Pret Zed', categoryId: 'debt', source: 'statement' }));
  const typed = repeat({ name: 'Piano', merchant: undefined, cents: 15100, anchor: '2030-11-15', from: 'you' });

  test('is not suggested again once a statement shows it', () => {
    expect(summarize(world(settings(), account(), ...paid), MONDAY).suggestions).toMatchObject([{ merchant: 'pret zed' }]);
    expect(summarize(world(settings(), account(), ...paid, typed), MONDAY).suggestions).toEqual([]);
  });

  test('hides no other bill', () => {
    const gym = ['2030-10-02', '2030-10-16', '2030-10-30'].map((date) => tx(date, -4000, { merchant: 'gym zed', categoryId: 'health', source: 'statement' }));
    expect(summarize(world(settings(), account(), ...paid, ...gym, typed), MONDAY).suggestions).toMatchObject([{ merchant: 'gym zed' }]);
  });
});

describe('loans', () => {
  test('each payment brings the loan down, interest included', () => {
    const data = world(
      settings(), account(), account({ id: 'loan', type: 'loan', balance: -500000, apr: 6, spendable: false }),
      repeat({ id: 'pay-loan', name: 'Loan', merchant: undefined, debtId: 'loan', cadence: 'monthly', anchor: '2030-11-30', day: 31, cents: 10000, from: 'you' }),
    );
    const { accounts, bills } = summarize(data, '2030-12-02');
    expect(accounts.find((view) => view.account.id === 'loan')).toMatchObject({ balance: -492384, estimated: true });
    expect(bills.filter((bill) => bill.status === 'due')[0]).toMatchObject({ due: '2030-12-31', cents: 10000 });
  });
});

describe('money between your own accounts', () => {
  test('an e-transfer from one of your banks to the other is neither spending nor income', () => {
    const data = world(
      settings(), account(), account({ id: 'bmo', bank: 'bmo', balance: 0, order: 1 }),
      tx(MONDAY, -20000, { merchant: 'interac-out', categoryId: 'other', source: 'statement' }),
      tx('2030-11-05', 20000, { accountId: 'bmo', merchant: 'interac-in', incomeType: 'other', unsure: true, source: 'statement' }),
    );
    const { week, txs, money } = summarize(data, '2030-11-05');
    expect(week.spent).toBe(0);
    expect(money.available).toBe(120000);
    expect(txs.map((t) => [t.kind, t.unsure])).toEqual([['transfer', undefined], ['transfer', undefined]]);
  });

  test('what you sorted by hand is left alone', () => {
    const data = world(
      settings(), account(), account({ id: 'bmo', bank: 'bmo', balance: 0, order: 1 }),
      tx(MONDAY, -20000, { merchant: 'interac-out', categoryBy: 'you' }),
      tx('2030-11-05', 20000, { accountId: 'bmo', merchant: 'interac-in' }),
    );
    expect(summarize(data, '2030-11-05').week.spent).toBe(20000);
  });
});

describe('it adapts by itself', () => {
  test('too much one week means a little less every week after', () => {
    const data = world(settings(), account(), tx(MONDAY, -21000));
    expect(summarize(data, MONDAY).week).toMatchObject({ safe: 0, over: 11000, next: 9000 });
    expect(summarize(data, '2030-11-08').week).toMatchObject({ allowance: 9000, safe: 9000, over: 0 });
  });

  test('money coming in raises the number at once', () => {
    expect(summarize(world(settings(), account(), tx(MONDAY, 24000)), MONDAY).week.allowance).toBe(12000);
  });

  test('when the target date gets close, or has passed, it still plans four weeks', () => {
    expect(summarize(world(settings({ target: '2030-11-03' }), account()), FRIDAY).week.allowance).toBe(30000);
    expect(summarize(world(settings({ target: '2029-01-01' }), account()), FRIDAY).week.allowance).toBe(30000);
  });
});

// "Put away each week" was a setting here until 1.1.0. As a goal it gives the same numbers.
describe('with pay', () => {
  const world = (...changes: Parameters<typeof fresh>) => {
    const data = fresh(...changes);
    return and(data, ...savingsToGoal(data, { today: MONDAY, now: 1 }));
  };
  const paid = settings({ mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' }, weeklySavings: 5000 });
  const pay = (date: string, more = {}) => tx(date, 80000, { incomeType: 'pay', merchant: 'paie', source: 'pay', ...more });

  test('the week is pay minus bills and savings', () => {
    const { week } = summarize(world(paid, account({ balance: 500000 }), repeat()), MONDAY);
    expect(week).toMatchObject({ allowance: 80000 - 7500 - 5000, capped: true });
  });

  test('when the bank account is low, only money that is really there counts', () => {
    const { week } = summarize(world(paid, account({ balance: 20000 })), MONDAY);
    expect(week.allowance).toBe(15000);
  });

  test('pay due today counts, pay that is late does not', () => {
    const low = account({ balance: 10000, balanceDate: '2030-11-06' });
    expect(summarize(world(paid, low), '2030-11-08').week.allowance).toBeGreaterThan(60000);
    const late = summarize(world(paid, low), '2030-11-09');
    expect(late.week.allowance).toBe(5000);
    expect(late.payday).toMatchObject({ date: '2030-11-08', cents: 80000 });
  });

  test('once the pay is in, it is not counted twice', () => {
    const data = world(paid, account({ balance: 10000, balanceDate: '2030-11-06' }), pay('2030-11-08'));
    const { week, payday, money } = summarize(data, '2030-11-08');
    expect(money.available).toBe(90000);
    expect(week.allowance).toBe(75000);
    expect(payday).toBeNull();
  });

  test('too much one week is paid back over the next four', () => {
    const old = fresh(paid, account({ balance: 900000, balanceDate: '2030-10-31' }), tx(MONDAY, -95000), pay('2030-11-08'));
    const data = and(old, ...savingsToGoal(old, { today: '2030-11-09', now: 1 }));
    expect(summarize(data, '2030-11-09').week.allowance).toBe(75000 - 20000 / 4);
    expect(summarize(data, '2030-12-07').week.allowance).toBe(75000);
  });

  test('pay that does not cover the bills falls back on sharing what you have', () => {
    const low = settings({ mode: 'pay', pay: { cents: 10000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' } });
    const { week, payTooLow } = summarize(world(low, account({ balance: 300000 }), repeat({ cents: 30000 })), MONDAY);
    expect(payTooLow).toBe(true);
    expect(week.allowance).toBeGreaterThan(10000);
  });
});

describe('pace and how long it lasts', () => {
  const history = [batch('2030-10-04', '2030-10-31'), ...[5, 12, 19, 26].map((d) => tx(`2030-10-${String(d).padStart(2, '0')}`, -10000, { source: 'statement' }))];

  test('uses real spending without the bills', () => {
    const data = world(settings(), account(), repeat(), ...history, tx('2030-10-25', -15000, { merchant: 'pret zed', source: 'statement' }));
    const { pace, lasts } = summarize(data, FRIDAY);
    expect(pace!.weekly).toBeGreaterThan(9300);
    expect(pace!.weekly).toBeLessThan(10700);
    // about 100 a week plus 75 a week for the piano, out of 1200
    expect(lasts!.weeks).toBe(6);
  });

  test('the TFSA shows as extra weeks', () => {
    const { lasts, lastsWithTfsa } = summarize(world(settings(), account(), account({ id: 'tfsa', type: 'tfsa', balance: 60000, spendable: false }), ...history), FRIDAY);
    expect(lastsWithTfsa!.weeks - lasts!.weeks).toBeGreaterThanOrEqual(5);
  });

  test('cash from a machine counts as spent when you do not follow your wallet', () => {
    const withdrawal = { kind: 'transfer', merchant: 'cash-out', source: 'statement' } as const;
    const base = [settings(), account(), ...history, tx('2030-10-15', -40000, withdrawal)];
    const wallet = [account({ id: 'cash', type: 'cash', bank: 'other' }), snapshot('2030-10-01', 0, 'cash'), snapshot('2030-10-31', 40000, 'cash')];
    expect(summarize(world(...base), FRIDAY).pace!.weekly).toBeGreaterThan(17000);
    expect(summarize(world(...base, ...wallet), FRIDAY).pace!.weekly).toBeLessThan(11000);
  });

  test('a usual month per category, for suggesting budgets', () => {
    const { usualMonth } = summarize(world(settings(), account(), ...history), FRIDAY);
    expect(usualMonth('shopping')).toBeGreaterThan(40000);
    expect(usualMonth('shopping')).toBeLessThan(47000);
    expect(usualMonth('travel')).toBe(0);
  });
});

test('transactions come newest first', () => {
  const data = and(world(settings(), account()), tx('2030-11-02', -100), tx(MONDAY, -200, { createdAt: 10 }), tx(MONDAY, -300, { createdAt: 20 }));
  expect(summarize(data, MONDAY).txs.map((t) => t.cents)).toEqual([-300, -200, -100]);
  expect(makeTx(MONDAY, -1).kind).toBe('expense');
});
