import { describe, expect, test } from 'vitest';
import { addDays } from '../../src/core/dates';
import { purchasesFor } from '../../src/core/goals';
import { summarize } from '../../src/core/summary';
import { type Change, type Goal, put } from '../../src/data/model';
import { account, batch, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const tfsa = (more = {}) => account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, order: 5, ...more });
// Twelve weeks from this Friday, 1,200 in the bank.
const see = (...changes: Change[]) => summarize(world(settings(), account(), ...changes), FRIDAY);

describe('the money in your goals', () => {
  test('stays in your bank, and is never money to spend', () => {
    const { money, week, accounts } = see(goal({ saved: 36000 }));
    expect(accounts[0]!.balance).toBe(120000);
    expect(money).toMatchObject({ accounts: 120000, goals: 36000, available: 84000 });
    expect(week.allowance).toBe(7000);
  });

  test('what it still gets comes off too', () => {
    const { week, goals } = see(goal({ saved: 36000, target: 60000, weekly: 2000 }));
    // Twelve weeks of 20.
    expect(week).toMatchObject({ allowance: 5000, limit: { goals: 24000 } });
    expect(goals[0]).toMatchObject({ holds: 36000, left: 24000, week: 2000, wants: 2000, ready: addDays(FRIDAY, 77) });
  });

  test('neither counts in how long your money lasts', () => {
    const history = [batch('2030-10-04', '2030-10-31'), ...[7, 14, 21, 28].map((day) => tx(`2030-10-${String(day).padStart(2, '0')}`, -10000, { source: 'statement' }))];
    const none = see(...history);
    expect(none.lasts!.weeks).toBe(12);
    expect(see(...history, goal({ saved: 60000 })).lasts!.weeks).toBe(6);
    // 100 a week, and 20 for the goal at the start of each one: the eleventh doesn't fit.
    expect(see(...history, goal({ weekly: 2000 })).lasts!.until).toBe(addDays(FRIDAY, 69));
    // Money kept in the TFSA isn't in "with TFSA" either.
    const kept = see(...history, tfsa(), goal({ saved: 50000, accountId: 'tfsa' }));
    expect(kept.lasts!.weeks).toBe(12);
    expect(kept.lastsWithTfsa).toBeNull();
    expect(see(...history, tfsa()).lastsWithTfsa!.weeks).toBe(17);
  });

  test('kept in the TFSA, it was never in the number', () => {
    const { money, goals } = see(tfsa(), goal({ saved: 30000, accountId: 'tfsa' }));
    expect(money).toMatchObject({ goals: 0, available: 120000 });
    expect(goals[0]).toMatchObject({ holds: 30000, inside: false });
    // An account that counts as money to spend, or that is gone, can't hide it.
    expect(see(tfsa({ spendable: true }), goal({ saved: 30000, accountId: 'tfsa' })).money).toMatchObject({ goals: 30000, available: 140000 });
    expect(see(goal({ saved: 30000, accountId: 'gone' })).money).toMatchObject({ goals: 30000, available: 90000 });
  });

  test('a date that passed asks for a new one, and plans nothing', () => {
    const { goals, week } = see(goal({ target: 60000, by: addDays(FRIDAY, -1) }));
    expect(goals[0]).toMatchObject({ overdue: true, week: 0, ready: null });
    expect(week.allowance).toBe(10000);
    expect(see(goal({ target: 60000, saved: 60000, by: addDays(FRIDAY, -1) })).goals[0]).toMatchObject({ overdue: false, left: 0 });
  });
});

describe('buying it', () => {
  const pc = goal({ saved: 60000, target: 60000 });

  test('the part the goal pays leaves the week alone, the rest is a purchase like any other', () => {
    const before = see(pc);
    const bought = see(goal({ saved: 60000, target: 60000, bought: FRIDAY }), tx(FRIDAY, -65000, { goal: { parts: [{ id: 'pc', cents: 60000 }], done: true } }));
    expect(before.week).toMatchObject({ allowance: 5000, spent: 0 });
    expect(bought.week).toMatchObject({ allowance: 5000, spent: 5000, safe: 0 });
    expect(bought.goals[0]).toMatchObject({ holds: 0, saved: 60000, used: 60000, left: 0 });
    expect(bought.txs[0]!.cents).toBe(-65000);
  });

  test('on a card it is the same', () => {
    const card = account({ id: 'card', type: 'card', balance: 0, carried: 0, order: 2 });
    const bought = see(pc, card, tx(FRIDAY, -60000, { accountId: 'card', goal: { parts: [{ id: 'pc', cents: 60000 }] } }));
    expect(bought.week).toMatchObject({ allowance: 5000, spent: 0 });
    // Paid off: the bank has less, and the card too.
    const paid = tx(FRIDAY, -60000, { kind: 'transfer', merchant: 'card-payment', createdAt: 9000 });
    expect(see(pc, card, tx(FRIDAY, -60000, { accountId: 'card', goal: { parts: [{ id: 'pc', cents: 60000 }] } }), paid).week).toMatchObject({ allowance: 5000, spent: 0 });
  });

  test('it stays out of the budgets and the usual spending', () => {
    const history = batch('2030-10-04', '2030-10-31');
    const budget = put('budget', { id: 'b', categoryId: 'shopping', cents: 20000, period: 'month', createdAt: 1 });
    const old = (more = {}) => tx('2030-10-18', -60000, { source: 'statement', ...more });
    expect(see(history, old()).pace!.weekly).toBeGreaterThan(10000);
    expect(see(history, pc, old({ goal: { parts: [{ id: 'pc', cents: 60000 }] } })).pace!.weekly).toBe(0);
    expect(see(budget, pc, tx(FRIDAY, -65000, { goal: { parts: [{ id: 'pc', cents: 60000 }] } })).budgets[0]!.spent).toBe(5000);
  });

  test('once the goal is deleted, what it paid for is still not from this week', () => {
    const bought = tx(FRIDAY, -60000, { goal: { parts: [{ id: 'pc', cents: 60000 }] } });
    expect(see(bought).week).toMatchObject({ allowance: 5000, spent: 0 });
  });

  test('from your bank while the goal is in the TFSA: the week shows it until you move the money', () => {
    const kept = [tfsa(), goal({ saved: 50000, accountId: 'tfsa' }), tx(FRIDAY, -50000, { goal: { parts: [{ id: 'pc', cents: 50000 }], from: 'tfsa' } })];
    const before = see(...kept);
    expect(before.goals[0]).toMatchObject({ holds: 0, toMove: 50000 });
    expect(before.money).toMatchObject({ available: 70000, tfsa: 50000 });
    const moved = see(...kept, tx(FRIDAY, 50000, { kind: 'transfer', merchant: 'transfer-in', goal: { parts: [{ id: 'pc', cents: 50000 }], with: 'tfsa', back: true } }));
    expect(moved.goals[0]).toMatchObject({ holds: 0, toMove: 0 });
    expect(moved.money).toMatchObject({ available: 120000, tfsa: 0 });
  });
});

describe('money moved to where the goal is kept', () => {
  const kept = goal({ saved: 0, accountId: 'tfsa', weekly: 2000, answered: FRIDAY, puts: [{ week: FRIDAY, cents: 2000, most: 2000 }] });
  const moved = (cents: number, more = {}) => tx(FRIDAY, -cents, { kind: 'transfer', merchant: 'transfer-out', goal: { parts: [{ id: 'pc', cents }], with: 'tfsa' }, ...more });

  test('leaves one account, reaches the other, and the goal has it', () => {
    const { accounts, goals, week, money } = see(tfsa(), kept, moved(2000));
    expect(accounts.map(({ balance }) => balance)).toEqual([118000, 52000]);
    expect(goals[0]).toMatchObject({ holds: 2000, saved: 2000 });
    expect(money.available).toBe(118000);
    // The same week as before you moved it.
    expect(week.allowance).toBe(see(tfsa(), goal({ accountId: 'tfsa', weekly: 2000 })).week.allowance);
  });

  test('taken back out, it is money to spend again', () => {
    const { accounts, goals } = see(tfsa(), kept, moved(2000), tx(FRIDAY, 1500, { kind: 'transfer', merchant: 'transfer-in', goal: { parts: [{ id: 'pc', cents: -1500 }], with: 'tfsa' } }));
    expect(accounts.map(({ balance }) => balance)).toEqual([119500, 50500]);
    expect(goals[0]!.holds).toBe(500);
  });
});

describe('goals next to your pay', () => {
  const paid = (more = {}) => settings({ mode: 'pay', pay: { cents: 80000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' }, ...more });
  const pay = (...changes: Change[]) => summarize(world(paid(), account({ balance: 500000 }), ...changes), '2030-11-04');

  test('the week is pay minus bills and goals', () => {
    expect(pay(repeat(), goal({ weekly: 5000 })).week).toMatchObject({ allowance: 80000 - 7500 - 5000, capped: true });
  });

  test('putting it away changes nothing, not this week gives it back', () => {
    const put_ = pay(repeat(), goal({ weekly: 5000, saved: 5000, answered: FRIDAY, puts: [{ week: FRIDAY, cents: 5000, most: 5000 }] }));
    expect(put_.week.allowance).toBe(67500);
    const skipped = pay(repeat(), goal({ weekly: 5000, answered: FRIDAY })).week;
    expect(skipped).toMatchObject({ allowance: 72500, next: 67500 });
  });

  test('goals never make the pay too low, only the bills do', () => {
    const small = (...changes: Change[]) => summarize(world(paid({ pay: { cents: 15000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' } }), account({ balance: 500000 }), ...changes), '2030-11-04');
    const bills = repeat({ cents: 24000 });
    expect(small(bills)).toMatchObject({ payTooLow: false, week: { allowance: 3000 } });
    expect(small(bills, goal({ weekly: 4000 }))).toMatchObject({ payTooLow: false, week: { allowance: 0, squeezed: true } });
    expect(small(repeat({ cents: 40000 }), goal({ weekly: 4000 })).payTooLow).toBe(true);
  });
});

describe('where a week goes', () => {
  test('living off savings: the bills until the date, your goals, and you', () => {
    // 300 a month, so 3 payments in 12 weeks.
    const { split, week } = see(repeat({ cadence: 'monthly', anchor: '2030-11-05', cents: 30000 }), goal({ weekly: 1000 }));
    expect(split).toEqual({ weeks: 1, bills: 7500, goals: 1000, you: week.allowance, stays: 0, total: 7500 + 1000 + week.allowance, short: false });
  });

  test('a pay adds up to the cent, and says what stays when the week is lower than usual', () => {
    const paid = (cents: number, cadence: 'weekly' | 'biweekly' | 'monthly', balance = 500000) =>
      summarize(world(settings({ mode: 'pay', pay: { cents, cadence, anchor: FRIDAY, accountId: 'chq' } }), account({ balance }), repeat({ cents: 10001, cadence: 'monthly', anchor: '2030-11-05' }), goal({ weekly: 2000 })), '2030-11-04').split;
    for (const cadence of ['weekly', 'biweekly', 'monthly'] as const) {
      const { bills, goals, you, stays, total } = paid(80000, cadence);
      expect(bills + goals + you + stays).toBe(80000);
      expect(total).toBe(80000);
      expect(stays).toBeGreaterThanOrEqual(0);
    }
    expect(paid(80000, 'weekly')).toMatchObject({ weeks: 1, goals: 2000, bills: 2308, stays: 0 });
    expect(paid(80000, 'biweekly')).toMatchObject({ weeks: 2, goals: 4000 });
    // Last week went over, so this one gets less.
    expect(paid(80000, 'weekly', 30000).stays).toBeGreaterThan(0);
  });

  test('a pay smaller than the bills goes to the bills', () => {
    const { split } = summarize(world(settings({ mode: 'pay', pay: { cents: 10000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' } }), account({ balance: 500000 }), repeat({ cents: 40000 }), goal({ weekly: 2000 })), '2030-11-04');
    expect(split).toMatchObject({ bills: 10000, goals: 0, you: 0, stays: 0, total: 10000, short: true });
  });
});

describe('which purchase could be the goal', () => {
  const pc = (more: Partial<Goal> = {}) => put('goal', { id: 'pc', name: 'New PC', saved: 90000, target: 100000, createdAt: 1, ...more });
  const found = (...changes: Change[]) => {
    const summary = summarize(world(settings(), account({ balance: 500000 }), account({ id: 'card', type: 'card', balance: 0, spendable: false }), account({ id: 'tfsa', type: 'tfsa', balance: 500000 }), ...changes), '2030-11-20');
    return purchasesFor(summary, summary.goals[0]!).map(({ id }) => id);
  };

  test('the closest in price first, three at most, only big enough and recent ones', () => {
    expect(found(pc(), tx('2030-11-10', -40000, { id: 'half' }), tx('2030-11-12', -98000, { id: 'near' }), tx('2030-11-13', -105000, { id: 'above', accountId: 'card' }), tx('2030-11-14', -130000, { id: 'more' }), tx('2030-11-15', -2000, { id: 'lunch' }), tx('2030-08-01', -100000, { id: 'old' }))).toEqual(['near', 'above', 'more']);
  });

  test('never a bill, money that only moved, one another goal paid, or one from an account that does not count', () => {
    const bill = repeat({ id: 'rent', cents: 100000, cadence: 'monthly', anchor: '2030-11-05' });
    expect(found(pc(), bill, tx('2030-11-05', -100000, { merchant: 'pret zed' }), tx('2030-11-10', -100000, { kind: 'transfer' }), tx('2030-11-11', -100000, { goal: { parts: [{ id: 'other', cents: 100000 }] } }), tx('2030-11-12', -100000, { accountId: 'tfsa' }), tx('2030-11-13', 100000))).toEqual([]);
  });

  test('without a price it goes by what the goal holds', () => {
    expect(found(pc({ target: undefined, saved: 5000 }), tx('2030-11-10', -6000, { id: 'boots' }), tx('2030-11-11', -500))).toEqual(['boots']);
  });
});
