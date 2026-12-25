import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { nextOccurrence } from '../../src/core/schedule';
import { summarize } from '../../src/core/summary';
import {
  addAccount, addLoan, addRepeat, alwaysFor, confirmRepeat, deleteAccount, deleteTransaction, dismissRepeat, editTransaction, gotPaid, guessPending, planCardPayment, planPay, quickAdd, setBalances, setBudget, stopRepeat,
} from '../../src/data/actions';
import { applyChanges, type Change, type VaultData } from '../../src/data/model';
import { account, FRIDAY, makeTx, repeat, settings, tx, world } from '../fixtures/world';

const MONDAY = '2030-11-04';
const at = (today: ISODate, now = 5000) => ({ today, now });
const all = (data: VaultData) => [...data.transaction.values()];
const run = (data: VaultData, changes: readonly Change[]) => applyChanges(data, changes);
const balance = (data: VaultData, id: string, today: ISODate) => summarize(data, today).accounts.find((view) => view.account.id === id)!.balance;

describe('typing a balance', () => {
  test('money that went missing this week becomes "not tracked" spending today', () => {
    const data = world(settings(), account(), tx(MONDAY, -2000));
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 110000 }], at('2030-11-05')));
    expect(balance(after, 'chq', '2030-11-05')).toBe(110000);
    expect(all(after).find((t) => t.merchant === 'adjustment')).toMatchObject({ cents: -8000, kind: 'expense', source: 'adjustment', since: FRIDAY, date: '2030-11-05' });
    expect(summarize(after, '2030-11-05').week).toMatchObject({ allowance: 10000, spent: 10000 });
  });

  test('when the last balance is older than this week, it goes to last week', () => {
    const data = world(settings(), account());
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 110000 }], at('2030-11-12')));
    expect(all(after)[0]).toMatchObject({ date: '2030-11-07', since: FRIDAY, cents: -10000 });
    expect(summarize(after, '2030-11-12').week.spent).toBe(0);
  });

  test('more money than expected is income, not negative spending', () => {
    const data = world(settings(), account());
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 125000 }], at(MONDAY)));
    expect(all(after)[0]).toMatchObject({ kind: 'income', incomeType: 'other', cents: 5000 });
    expect(summarize(after, MONDAY).week.spent).toBe(0);
  });

  test('the same balance, or a few cents off, adds nothing but is remembered as confirmed', () => {
    const data = world(settings(), account());
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 119950 }], at(MONDAY)));
    expect(all(after)).toEqual([]);
    expect(after.account.get('chq')).toMatchObject({ balance: 119950, balanceDate: MONDAY, balanceFrom: 'you', balanceAt: 5000 });
    expect(after.snapshot.get(`chq:${MONDAY}`)).toMatchObject({ cents: 119950, from: 'you' });
    expect(after.settings.get('settings')!.checkedWeek).toBe(FRIDAY);
  });

  test('paying the card is not spending when both balances are typed', () => {
    const data = world(settings(), account(), account({ id: 'card', type: 'card', balance: -180000, carried: 180000, order: 1 }));
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 68000 }, { accountId: 'card', cents: -130000 }], at(MONDAY)));
    // 500 went to the card, 20 was spent.
    expect(summarize(after, MONDAY)).toMatchObject({ week: { spent: 2000 }, money: { owed: 130000, available: 68000 } });
    expect(all(after).map((t) => [t.kind, t.cents]).sort()).toEqual([['expense', -2000], ['transfer', -50000], ['transfer', 50000]]);
  });

  test('taking out cash is not spending, what left the wallet is', () => {
    const data = world(settings(), account(), account({ id: 'cash', type: 'cash', bank: 'other', balance: 0, order: 1 }));
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 114000 }, { accountId: 'cash', cents: 2000 }], at(MONDAY)));
    expect(summarize(after, MONDAY)).toMatchObject({ week: { spent: 4000 }, money: { available: 116000 } });
  });

  test('new card purchases stay new, old debt stays old', () => {
    const data = world(settings(), account(), account({ id: 'card', type: 'card', balance: -180000, carried: 180000, order: 1 }));
    const more = run(data, setBalances(data, [{ accountId: 'card', cents: -185000 }], at(MONDAY)));
    expect(summarize(more, MONDAY).accounts[1]!.card).toEqual({ owed: 185000, carried: 180000, fresh: 5000 });
    expect(summarize(more, MONDAY).week.spent).toBe(5000);
    const less = run(more, setBalances(more, [{ accountId: 'card', cents: -100000 }], at('2030-11-05', 6000)));
    expect(summarize(less, '2030-11-05').accounts[1]!.card).toEqual({ owed: 100000, carried: 100000, fresh: 0 });
  });

  test('a bill that was not taken out yet is still counted as coming', () => {
    const data = world(settings(), account(), repeat({ anchor: MONDAY }));
    const key = `piano|${MONDAY}`;
    const after = run(data, setBalances(data, [{ accountId: 'chq', cents: 120000, pending: [key] }], at(MONDAY)));
    expect(all(after)).toEqual([]);
    expect(balance(after, 'chq', MONDAY)).toBe(120000);
    expect(summarize(after, MONDAY).week.allowance).toBe(summarize(data, MONDAY).week.allowance);
    expect(balance(after, 'chq', '2030-11-08')).toBe(105000);
  });

  test('guesses which bills are not out yet from the difference', () => {
    const bills = [{ key: 'a', cents: 15000 }, { key: 'b', cents: 4000 }];
    expect(guessPending(15000, bills)).toEqual(['a']);
    expect(guessPending(12000, bills)).toEqual(['a']);
    expect(guessPending(19000, bills)).toEqual(['a', 'b']);
    expect(guessPending(1000, bills)).toEqual([]);
    expect(guessPending(-5000, bills)).toEqual([]);
  });

  test('a TFSA or loan balance is just replaced', () => {
    const data = world(settings(), account(), account({ id: 'tfsa', type: 'tfsa', balance: 100, spendable: false }));
    expect(all(run(data, setBalances(data, [{ accountId: 'tfsa', cents: 50000 }], at(MONDAY))))).toEqual([]);
  });
});

describe('quick add', () => {
  test('saves a purchase in one go and remembers the account', () => {
    const data = world(settings(), account());
    const after = run(data, quickAdd(data, { cents: 1250, categoryId: 'eating', accountId: 'chq', date: MONDAY }, 5000));
    expect(all(after)[0]).toMatchObject({ cents: -1250, kind: 'expense', categoryId: 'eating', categoryBy: 'you', source: 'quick', merchant: 'quick', date: MONDAY });
    expect(after.settings.get('settings')!.quickAccountId).toBe('chq');
  });

  test('money in', () => {
    const data = world(settings(), account());
    const after = run(data, quickAdd(data, { cents: 5000, incomeType: 'side', accountId: 'chq', date: MONDAY }, 5000));
    expect(all(after)[0]).toMatchObject({ cents: 5000, kind: 'income', incomeType: 'side' });
  });

  test('a forgotten purchase explains part of the "not tracked" money instead of counting twice', () => {
    const data = world(settings(), account());
    const typed = run(data, setBalances(data, [{ accountId: 'chq', cents: 110000 }], at('2030-11-05')));
    const after = run(typed, quickAdd(typed, { cents: 6000, categoryId: 'fun', accountId: 'chq', date: MONDAY }, 6000));
    expect(all(after).map((t) => t.cents).sort()).toEqual([-4000, -6000]);
    expect(summarize(after, '2030-11-05')).toMatchObject({ week: { spent: 10000 }, money: { available: 110000 } });
    const later = run(typed, quickAdd(typed, { cents: 6000, categoryId: 'fun', accountId: 'chq', date: '2030-11-05' }, 6000));
    expect(summarize(later, '2030-11-05')).toMatchObject({ week: { spent: 16000 }, money: { available: 104000 } });
  });

  test('a forgotten purchase is found in a gap that opened last week, also after another balance', () => {
    const data = world(settings(), account({ balanceDate: '2030-10-28' }));
    let after = run(data, setBalances(data, [{ accountId: 'chq', cents: 110000 }], at('2030-11-03')));
    after = run(after, setBalances(after, [{ accountId: 'chq', cents: 110000 }], { today: '2030-11-05', now: 5500 }));
    after = run(after, quickAdd(after, { cents: 6000, categoryId: 'fun', accountId: 'chq', date: '2030-11-02' }, 6000));
    expect(all(after).map((t) => t.cents).sort()).toEqual([-4000, -6000]);
  });
});

describe('fixing a transaction', () => {
  const shops = world(settings(), account(), ...['a', 'b'].map((id) => tx(MONDAY, -1000, { id, merchant: 'zed', source: 'statement' })), tx(MONDAY, -1000, { id: 'c', merchant: 'zed', categoryId: 'gifts', categoryBy: 'you' }));

  test('only this one', () => {
    const after = run(shops, editTransaction(shops, 'a', { categoryId: 'fun' }));
    expect(all(after).map((t) => [t.id, t.categoryId, t.categoryBy])).toEqual([['a', 'fun', 'you'], ['b', 'shopping', 'auto'], ['c', 'gifts', 'you']]);
  });

  test('always for this shop: past ones too, except what you set yourself', () => {
    const after = run(shops, alwaysFor(shops, 'a', { categoryId: 'fun' }, 5000));
    expect(all(after).map((t) => [t.categoryId, t.categoryBy])).toEqual([['fun', 'rule'], ['fun', 'rule'], ['gifts', 'you']]);
    expect([...after.rule.values()]).toMatchObject([{ merchant: 'zed', categoryId: 'fun' }]);
    const again = run(after, alwaysFor(after, 'b', { categoryId: 'health' }, 6000));
    expect([...again.rule.values()]).toHaveLength(1);
  });

  test('always for money coming in leaves the purchases at the same place alone, and the other way around', () => {
    const data = world(
      settings(), account(),
      tx(MONDAY, -3900, { id: 'fee', merchant: 'bidule', categoryId: 'subs', source: 'statement' }),
      tx(MONDAY, 20000, { id: 'sale', merchant: 'bidule', incomeType: 'other', unsure: true, source: 'statement' }),
      tx('2030-11-05', 5000, { id: 'sale2', merchant: 'bidule', incomeType: 'other', unsure: true, source: 'statement' }),
    );
    const sold = run(data, alwaysFor(data, 'sale', { kind: 'income', incomeType: 'side' }, 5000));
    expect(sold.transaction.get('fee')).toEqual(data.transaction.get('fee'));
    expect(sold.transaction.get('sale2')).toMatchObject({ kind: 'income', incomeType: 'side', unsure: undefined });
    const sorted = run(sold, alwaysFor(sold, 'fee', { categoryId: 'shopping' }, 6000));
    expect(sorted.transaction.get('fee')).toMatchObject({ kind: 'expense', categoryId: 'shopping' });
    expect(sorted.transaction.get('sale')).toEqual(sold.transaction.get('sale'));
    expect([...sorted.rule.values()].map(({ into, incomeType, categoryId }) => [!!into, incomeType, categoryId])).toEqual([[true, 'side', undefined], [false, undefined, 'shopping']]);
  });

  test('a refund goes with the purchases', () => {
    const data = world(
      settings(), account(),
      tx(MONDAY, -3900, { id: 'bought', merchant: 'bidule', source: 'statement' }),
      tx('2030-11-05', 3900, { id: 'back', kind: 'expense', merchant: 'bidule', source: 'statement' }),
    );
    for (const id of ['bought', 'back']) {
      const after = run(data, alwaysFor(data, id, { categoryId: 'gifts' }, 5000));
      expect(all(after).map((t) => [t.kind, t.categoryId])).toEqual([['expense', 'gifts'], ['expense', 'gifts']]);
      expect([...after.rule.values()].map(({ into, categoryId }) => [!!into, categoryId])).toEqual([[false, 'gifts']]);
    }
  });

  test('saying what money in was', () => {
    const data = world(settings(), account(), tx(MONDAY, 5000, { id: 'in', unsure: true, incomeType: 'other' }));
    expect(all(run(data, editTransaction(data, 'in', { incomeType: 'pay' })))[0]).toMatchObject({ incomeType: 'pay', unsure: undefined });
    expect(all(run(data, editTransaction(data, 'in', { kind: 'transfer' })))[0]).toMatchObject({ kind: 'transfer', unsure: undefined, categoryBy: 'you' });
  });

  test('only what you typed can be deleted', () => {
    expect(all(run(shops, deleteTransaction(shops, 'a')))).toHaveLength(3);
    expect(all(run(shops, deleteTransaction(shops, 'c')))).toHaveLength(2);
  });
});

describe('repeats, loans and budgets', () => {
  const bills = world(settings(), account(), ...['2030-10-04', '2030-10-18'].map((date) => tx(date, -15000, { merchant: 'pret zed', name: 'Pret Zed', categoryId: 'debt', source: 'statement' })));

  test('a confirmed suggestion becomes a bill and is not suggested again', () => {
    const [found] = summarize(bills, MONDAY).suggestions;
    const after = run(bills, confirmRepeat(found!, { name: 'Piano' }, at(MONDAY)));
    expect([...after.recurring.values()]).toMatchObject([{ status: 'confirmed', name: 'Piano', cadence: 'biweekly', cents: 15000, from: 'found', setOn: MONDAY }]);
    expect(summarize(after, MONDAY)).toMatchObject({ suggestions: [], repeats: [{ next: '2030-11-15' }] });
  });

  test('a dismissed suggestion stays away', () => {
    const after = run(bills, dismissRepeat(summarize(bills, MONDAY).suggestions[0]!, at(MONDAY)));
    expect(summarize(after, MONDAY)).toMatchObject({ suggestions: [], repeats: [] });
  });

  test('stopping a found bill does not bring the suggestion back', () => {
    const on = run(bills, confirmRepeat(summarize(bills, MONDAY).suggestions[0]!, {}, at(MONDAY)));
    const off = run(on, stopRepeat(on, [...on.recurring.keys()][0]!, at(MONDAY)));
    expect(summarize(off, MONDAY)).toMatchObject({ suggestions: [], repeats: [] });
  });

  test('a bill by hand', () => {
    const after = run(bills, addRepeat(bills, { name: 'Assurance', cents: 9900, cadence: 'monthly', anchor: '2030-11-30', categoryId: 'car' }, at(MONDAY)));
    expect([...after.recurring.values()]).toMatchObject([{ name: 'Assurance', cents: 9900, min: 9900, max: 9900, from: 'you', status: 'confirmed' }]);
  });

  test('a loan brings its payment along', () => {
    const data = world(settings(), account());
    const after = run(data, addLoan(data, { name: 'Pret etudes', bank: 'bmo', owed: 500000, apr: 6, payment: 10000, cadence: 'monthly', next: '2030-11-30' }, at(MONDAY)));
    const { accounts, repeats, week } = summarize(after, MONDAY);
    expect(accounts[1]).toMatchObject({ balance: -500000, account: { type: 'loan', apr: 6, spendable: false } });
    expect(repeats).toMatchObject([{ cents: 10000, next: '2030-11-30', repeat: { debtId: accounts[1]!.account.id, day: 31 } }]);
    expect(week.allowance).toBe((120000 - 2 * 10000) / 12 | 0);
  });

  test('one budget per category, and zero removes it', () => {
    const data = world(settings(), account());
    const set = run(data, setBudget(data, 'eating', 20000, 'month', 5000));
    const changed = run(set, setBudget(set, 'eating', 5000, 'week', 6000));
    expect([...changed.budget.values()]).toMatchObject([{ categoryId: 'eating', cents: 5000, period: 'week' }]);
    expect(run(changed, setBudget(changed, 'eating', 0, 'week', 7000)).budget.size).toBe(0);
  });
});

describe('accounts and pay', () => {
  test('a new card starts with everything owed as old debt', () => {
    const data = world(settings());
    const after = run(data, addAccount(data, { bank: 'scotia', type: 'card', cents: -180000 }, at(FRIDAY)));
    expect([...after.account.values()][0]).toMatchObject({ balance: -180000, carried: 180000, spendable: false, balanceDate: FRIDAY });
  });

  test('deleting an account takes everything of it along', () => {
    const data = world(settings({ quickAccountId: 'chq' }), account(), account({ id: 'two' }), tx(MONDAY, -1), tx(MONDAY, -2, { accountId: 'two' }), repeat());
    const after = run(data, deleteAccount(data, 'chq'));
    expect(after.account.size).toBe(1);
    expect(all(after)).toHaveLength(1);
    expect([...after.recurring.values()][0]!.accountId).toBeUndefined();
    expect(after.settings.get('settings')!.quickAccountId).toBeUndefined();
  });

  test('what an account paid before you close it doesn’t come off another one', () => {
    const weekly = (more = {}) => repeat({ cents: 3000, cadence: 'weekly', anchor: MONDAY, setOn: FRIDAY, ...more });
    const two = account({ id: 'two', order: 1, balance: 50000 });
    const day = addDays(FRIDAY, 11);
    // Paid from it by name, or because it was your main one.
    for (const bill of [weekly(), weekly({ accountId: undefined })]) {
      const data = world(settings(), account(), two, bill);
      expect(summarize(data, day).accounts.map(({ balance }) => balance)).toEqual([114000, 50000]);
      const closed = run(data, deleteAccount(data, 'chq', { today: day }));
      expect(summarize(closed, day).accounts.map(({ balance }) => balance)).toEqual([50000]);
      expect(summarize(closed, day).repeats[0]).toMatchObject({ next: addDays(MONDAY, 14) });
      // The next one does.
      expect(summarize(closed, addDays(MONDAY, 14)).accounts.map(({ balance }) => balance)).toEqual([47000]);
    }
    // One that never went out still has to be paid, from the other account now.
    const waiting = world(settings(), account({ balanceDate: day, pending: [`r1|${addDays(MONDAY, 7)}`] }), account({ id: 'two', order: 1, balance: 50000, balanceDate: day }), weekly({ id: 'r1' }));
    const late = (data: VaultData) => summarize(data, day).bills.filter(({ status }) => status === 'late').map(({ due }) => due);
    expect(late(waiting)).toEqual([addDays(MONDAY, 7)]);
    const closed = run(waiting, deleteAccount(waiting, 'chq', { today: day }));
    expect(late(closed)).toEqual([addDays(MONDAY, 7)]);
  });

  const paid = settings({ mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' } });

  test('confirmed pay is added once, whatever was typed before', () => {
    // Balance typed on Saturday, pay was due Friday and came in after.
    const data = world(paid, account({ balance: 10000, balanceDate: '2030-11-09', balanceAt: 4000 }));
    const added = run(data, gotPaid(data, { date: '2030-11-08', cents: 80000, inBalance: false }, 5000));
    expect(summarize(added, '2030-11-09')).toMatchObject({ payday: null, money: { available: 90000 } });
    const already = run(data, gotPaid(data, { date: '2030-11-08', cents: 80000, inBalance: true }, 5000));
    expect(summarize(already, '2030-11-09')).toMatchObject({ payday: null, money: { available: 10000 } });
  });
});

test('makeTx gives every transaction its own id', () => {
  expect(makeTx(MONDAY, -1).id).not.toBe(makeTx(MONDAY, -1).id);
});

// In a short month, "the 31st" shows as the 28th. Saving the form again must not make it the 28th.
describe('dates at the end of a month', () => {
  const monthly = { cents: 64000, cadence: 'monthly' as const, anchor: '2031-01-31', accountId: 'chq' };
  const IN_FEBRUARY = '2031-02-10';

  test('pay on the 31st stays there', () => {
    const saved = planPay(monthly, { cents: 65000, cadence: 'monthly', next: '2031-02-28' }, IN_FEBRUARY);
    expect(saved).toMatchObject({ cents: 65000, accountId: 'chq' });
    expect(nextOccurrence(saved, IN_FEBRUARY)).toBe('2031-02-28');
    expect(nextOccurrence(saved, '2031-03-01')).toBe('2031-03-31');
  });

  test('pay on the 30th stays there too', () => {
    const saved = planPay({ ...monthly, anchor: '2031-01-30' }, { cents: 64000, cadence: 'monthly', next: '2031-02-28' }, IN_FEBRUARY);
    expect(nextOccurrence(saved, '2031-03-01')).toBe('2031-03-30');
  });

  test('a first payday on the last day of a month means every last day', () => {
    const saved = planPay(undefined, { cents: 64000, cadence: 'monthly', next: '2031-02-28' }, IN_FEBRUARY);
    expect(nextOccurrence(saved, '2031-03-01')).toBe('2031-03-31');
  });

  test('another date or rhythm counts from there', () => {
    const moved = planPay(monthly, { cents: 64000, cadence: 'monthly', next: '2031-02-15' }, IN_FEBRUARY);
    expect(nextOccurrence(moved, '2031-03-01')).toBe('2031-03-15');
    const faster = planPay(monthly, { cents: 64000, cadence: 'biweekly', next: '2031-02-28' }, IN_FEBRUARY);
    expect(nextOccurrence(faster, '2031-03-01')).toBe('2031-03-14');
  });

  describe('a card payment', () => {
    const card = account({ id: 'card', type: 'card', balance: -180000, carried: 180000, order: 1 });
    const payment = (anchor: ISODate) => repeat({ id: 'pay-card', merchant: 'card-payment', debtId: 'card', cadence: 'monthly', cents: 9000, anchor });

    test('stays on its day when only the amount changes', () => {
      const data = world(settings(), account(), card, payment('2031-01-30'));
      const after = run(data, planCardPayment(data, 'card', { cents: 15000, next: '2031-02-28' }, at(IN_FEBRUARY)));
      expect(after.recurring.get('pay-card')).toMatchObject({ cents: 15000 });
      expect(nextOccurrence(after.recurring.get('pay-card')!, '2031-03-01')).toBe('2031-03-30');
    });

    test('moves when you pick another day', () => {
      const data = world(settings(), account(), card, payment('2031-01-30'));
      const after = run(data, planCardPayment(data, 'card', { cents: 9000, next: '2031-02-20' }, at(IN_FEBRUARY)));
      expect(nextOccurrence(after.recurring.get('pay-card')!, '2031-03-01')).toBe('2031-03-20');
    });

    test('one that should be out by now still counts after changing the next ones', () => {
      const data = world(settings(), account({ balance: 120000 }), card, payment('2030-11-03'));
      expect(balance(data, 'chq', MONDAY)).toBe(111000);
      const after = run(data, planCardPayment(data, 'card', { cents: 9500, next: '2030-12-03' }, at(MONDAY)));
      expect(balance(after, 'chq', MONDAY)).toBe(111000);
    });
  });
});
