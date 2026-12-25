import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { deleteAccount, deleteTransaction, editTransaction, quickAdd, setBalances } from '../../src/data/actions';
import { buyWithGoal, coverFromGoal, linkMove, moveMoney, movedBack, placeGoal, putAway, removeGoal, saveGoal, skipWeek, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { account, and, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

const SUNDAY = '2030-11-03';
let clock = 5000;
const at = (today: ISODate = FRIDAY) => ({ today, now: ++clock });
const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const tfsa = (more = {}) => account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, order: 5, ...more });
const see = (data: VaultData, today: ISODate = FRIDAY) => summarize(data, today);
const only = (data: VaultData, today: ISODate = FRIDAY) => see(data, today).goals[0]!;
const typed = (data: VaultData) => [...data.transaction.values()];
const balances = (data: VaultData, today: ISODate = FRIDAY) => see(data, today).accounts.map(({ balance }) => balance);

describe('adding a goal and changing it', () => {
  test('an amount a week or a date, never both', () => {
    let data = world(settings(), account());
    data = and(data, ...saveGoal(data, { name: ' New PC ', icon: 'monitor', target: 120000, weekly: 2000 }, at()));
    const { id } = only(data).goal;
    expect(only(data).goal).toMatchObject({ name: 'New PC', icon: 'monitor', target: 120000, weekly: 2000, saved: 0 });
    data = and(data, ...saveGoal(data, { name: 'New PC', target: 120000, by: '2031-06-01' }, at(), id));
    expect(only(data).goal).toMatchObject({ id, by: '2031-06-01', icon: 'monitor', weekly: undefined });
    data = and(data, ...saveGoal(data, { name: 'New PC', weekly: 500 }, at(), id));
    expect(only(data).goal).toMatchObject({ weekly: 500, by: undefined, target: undefined });
    expect(data.goal.size).toBe(1);
  });

  test('changing a goal keeps what is in it', () => {
    let data = world(settings(), account(), goal({ saved: 34000, answered: FRIDAY, weekly: 2000, puts: [{ week: FRIDAY, cents: 2000, most: 2000 }] }));
    data = and(data, ...saveGoal(data, { name: 'PC', target: 90000, weekly: 3000 }, at(), 'pc'));
    expect(only(data)).toMatchObject({ holds: 34000, answered: true, put: 2000 });
  });

  test('deleting it gives its money back to the weeks', () => {
    const data = world(settings(), account(), goal({ saved: 36000 }));
    expect(see(data).week.allowance).toBe(7000);
    expect(see(and(data, ...removeGoal(data, 'pc'))).week.allowance).toBe(10000);
  });
});

describe('each Friday', () => {
  const two = world(settings(), account(), goal({ target: 60000, weekly: 2000 }), goal({ id: 'tires', name: 'Tires', weekly: 1000, createdAt: 2 }));

  test('put it away: one tap for all of them, and the week stays the same', () => {
    const data = and(two, ...putAway(two, at()));
    const [before, after] = [see(two), see(data)];
    expect(after.goals.map(({ holds, week, answered }) => [holds, week, answered])).toEqual([[2000, 0, true], [1000, 0, true]]);
    expect(after.week).toMatchObject({ allowance: before.week.allowance, next: before.week.next });
    // The money is still in the bank.
    expect(balances(data)).toEqual([120000]);
    expect(putAway(data, at())).toEqual([]);
    // The next Friday asks again.
    expect(only(data, addDays(FRIDAY, 7))).toMatchObject({ week: 2000, answered: false });
  });

  test('not this week gives it back to the weeks', () => {
    const data = and(two, ...skipWeek(two, at()));
    expect(only(data)).toMatchObject({ holds: 0, week: 0, answered: true });
    expect(see(data).week.allowance).toBeGreaterThan(see(two).week.allowance);
    expect(only(data, addDays(FRIDAY, 7)).week).toBe(2000);
  });

  test('only the last few weeks are remembered', () => {
    let data = two;
    for (let week = 0; week < 9; week++) data = and(data, ...putAway(data, at(addDays(FRIDAY, 7 * week))));
    expect(data.goal.get('pc')!.puts!.map((one) => one.week)).toEqual([28, 21, 14, 7, 0].map((days) => addDays(FRIDAY, 56 - days)));
    expect(data.goal.get('pc')!.saved).toBe(18000);
  });
});

describe('by hand', () => {
  const start = world(settings(), account(), goal({ saved: 5000, weekly: 2000 }));

  test('money put in counts for this week first', () => {
    const some = and(start, ...moveMoney(start, 'pc', 1500, at()));
    expect(only(some)).toMatchObject({ holds: 6500, week: 500, put: 1500 });
    const lots = and(start, ...moveMoney(start, 'pc', 9000, at()));
    // Only this week's amount counts for this week. The rest is extra.
    expect(only(lots)).toMatchObject({ holds: 14000, week: 0, put: 2000 });
    expect(see(lots).week.allowance).toBeLessThan(see(start).week.allowance);
  });

  test('money taken out is yours again, and never more than there is', () => {
    const data = and(start, ...moveMoney(start, 'pc', -9000, at()));
    expect(only(data)).toMatchObject({ holds: 0 });
    expect(balances(data)).toEqual([120000]);
    expect(see(data).money.available).toBe(120000);
    expect(moveMoney(data, 'pc', -100, at())).toEqual([]);
    // Put away and taken back the same week: as if it was never put away, and it isn't asked again.
    const back = and(start, ...putAway(start, at()));
    expect(only(and(back, ...moveMoney(back, 'pc', -2000, at())))).toMatchObject({ holds: 5000, put: 0, week: 0, answered: true });
  });

  test('never more than the accounts have after the bills', () => {
    const tight = and(start, repeat({ cadence: 'monthly', anchor: '2030-11-20', cents: 30000 }));
    const { free } = see(tight).week;
    expect(free).toBe(120000 - 5000 - 90000);
    expect(only(and(tight, ...moveMoney(tight, 'pc', 999999, at()))).holds).toBe(5000 + free);
    expect(see(and(tight, ...moveMoney(tight, 'pc', 999999, at()))).week.short).toBeNull();
  });
});

describe('kept in the TFSA', () => {
  const kept = world(settings(), account(), tfsa(), goal({ accountId: 'tfsa', weekly: 2000, target: 60000 }), goal({ id: 'trip', name: 'Trip', accountId: 'tfsa', weekly: 2500, createdAt: 2 }), goal({ id: 'tires', name: 'Tires', weekly: 1000, createdAt: 3 }));

  test('"I moved it" adds one transfer for all of them, and the week stays the same', () => {
    const data = and(kept, ...putAway(kept, at(SUNDAY)));
    expect(typed(data)).toMatchObject([{ accountId: 'chq', cents: -4500, kind: 'transfer', merchant: 'transfer-out', source: 'quick', since: FRIDAY, goal: { with: 'tfsa', parts: [{ id: 'pc', cents: 2000 }, { id: 'trip', cents: 2500 }] } }]);
    expect(balances(data, SUNDAY)).toEqual([115500, 54500]);
    expect(see(data, SUNDAY).goals.map(({ holds }) => holds)).toEqual([2000, 2500, 1000]);
    expect(see(data, SUNDAY).week).toMatchObject({ allowance: see(kept, SUNDAY).week.allowance, spent: 0 });
  });

  test('taken out by hand it comes back to your bank', () => {
    let data = and(kept, ...putAway(kept, at()));
    data = and(data, ...moveMoney(data, 'trip', -1500, at(SUNDAY)));
    expect(typed(data).at(-1)).toMatchObject({ cents: 1500, merchant: 'transfer-in', goal: { with: 'tfsa', parts: [{ id: 'trip', cents: -1500 }] } });
    expect(balances(data, SUNDAY)).toEqual([117000, 53000]);
    expect(see(data, SUNDAY).goals[1]!.holds).toBe(1000);
  });

  test('already out of the balance you typed: it is not taken off twice, and it was never spent', () => {
    // 45 moved on Friday, the balance typed on Sunday, then the tap.
    let data = and(kept, ...setBalances(kept, [{ accountId: 'chq', cents: 115500 }], at(SUNDAY)));
    expect(see(data, SUNDAY).week.spent).toBe(4500);
    data = and(data, ...putAway(data, at(SUNDAY), { inBalance: true }));
    expect(balances(data, SUNDAY)).toEqual([115500, 54500]);
    expect(see(data, SUNDAY).week).toMatchObject({ spent: 0, allowance: see(kept, SUNDAY).week.allowance });
    // Not out of it yet.
    const later = and(kept, ...setBalances(kept, [{ accountId: 'chq', cents: 120000 }], at(SUNDAY)));
    expect(balances(and(later, ...putAway(later, at(SUNDAY), { inBalance: false })), SUNDAY)).toEqual([115500, 54500]);
  });

  test('already out of a balance you typed twice since: it is still found', () => {
    // Moved on Saturday, typed on Sunday and Monday, said on Tuesday. The older gap, on Friday, was something else.
    const before = and(kept, ...setBalances(kept, [{ accountId: 'chq', cents: 117000 }], at()));
    let data = and(before, ...setBalances(before, [{ accountId: 'chq', cents: 112500 }], at(SUNDAY)));
    data = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 112500 }], at('2030-11-04')));
    expect(see(data, '2030-11-05').week.spent).toBe(7500);
    data = and(data, ...putAway(data, at('2030-11-05'), { inBalance: true }));
    expect(balances(data, '2030-11-05')).toEqual([112500, 54500]);
    expect(see(data, '2030-11-05').week.spent).toBe(3000);
  });

  test('the bank already shows it: that line is the one', () => {
    const line = tx(addDays(FRIDAY, 1), -4500, { id: 'line', source: 'statement', merchant: 'zed invest', name: 'Zed Invest', kind: 'transfer' });
    const data = and(kept, line);
    const { found } = see(data, SUNDAY);
    expect(found).toMatchObject({ tx: { id: 'line' }, parts: [{ id: 'pc', cents: 2000 }, { id: 'trip', cents: 2500 }] });
    const linked = and(data, ...linkMove(data, 'line', at(SUNDAY)));
    expect(see(linked, SUNDAY).goals.map(({ holds, week, put, answered }) => [holds, week, put, answered])).toEqual([[2000, 0, 2000, true], [2500, 0, 2500, true], [0, 1000, 0, false]]);
    expect(balances(linked, SUNDAY)).toEqual([115500, 54500]);
    expect(see(linked, SUNDAY).found).toBeNull();
    // One goal at a time.
    const alone = and(kept, tx(FRIDAY, -2500, { id: 'one', source: 'statement', merchant: 'interac-out', kind: 'expense' }));
    expect(see(alone, SUNDAY).found).toMatchObject({ parts: [{ id: 'trip' }] });
    expect(and(alone, ...linkMove(alone, 'one', at(SUNDAY))).transaction.get('one')).toMatchObject({ kind: 'transfer' });
    // A purchase of the same price isn't a move, and neither is one from last week.
    expect(see(and(kept, tx(FRIDAY, -2500, { source: 'statement' })), SUNDAY).found).toBeNull();
    expect(see(and(kept, tx(addDays(FRIDAY, -1), -2500, { source: 'statement', merchant: 'transfer-out', kind: 'transfer' })), SUNDAY).found).toBeNull();
  });

  test('removing the transfer takes the money back out of the goals, and asks again this week', () => {
    let data = and(kept, ...putAway(kept, at()));
    data = and(data, ...deleteTransaction(data, typed(data)[0]!.id));
    expect(see(data).goals.map(({ holds, week, answered }) => [holds, week, answered])).toEqual([[0, 2000, false], [0, 2500, false], [1000, 0, true]]);
    expect(balances(data)).toEqual([120000, 50000]);
  });

  test('removing a transfer whose money already came back out leaves the goal empty, not in debt', () => {
    let data = and(kept, ...putAway(kept, at()));
    const first = typed(data)[0]!.id;
    data = and(data, ...moveMoney(data, 'pc', -2000, at()));
    data = and(data, ...deleteTransaction(data, first));
    expect(only(data)).toMatchObject({ holds: 0, saved: 0 });
    expect(only(and(data, ...moveMoney(data, 'pc', 700, at()))).holds).toBe(700);
  });

  test('a line that wasn’t for your goals after all', () => {
    const start = and(kept, tx(FRIDAY, -4500, { id: 'line', source: 'statement', merchant: 'zed invest', kind: 'transfer' }));
    const linked = and(start, ...linkMove(start, 'line', at(SUNDAY)));
    const back = and(linked, ...unlinkGoal(linked, 'line'));
    expect(back.transaction.get('line')!.goal).toBeUndefined();
    expect(see(back, SUNDAY).goals.map(({ holds, week, answered }) => [holds, week, answered])).toEqual([[0, 2000, false], [0, 2500, false], [0, 1000, false]]);
  });

  test('changing its amount changes the goals with it', () => {
    let data = and(kept, ...putAway(kept, at()));
    data = and(data, ...editTransaction(data, typed(data)[0]!.id, { cents: -4000 }));
    expect(see(data).goals.map(({ holds }) => holds)).toEqual([2000, 2000, 1000]);
    expect(balances(data)).toEqual([116000, 54000]);
  });

  test('kept somewhere else from now on: the money moves with it, or was there already', () => {
    const start = world(settings(), account(), tfsa(), goal({ saved: 36000 }));
    const moved = and(start, ...placeGoal(start, 'pc', 'tfsa', { moved: true }, at()));
    expect(only(moved)).toMatchObject({ holds: 36000, inside: false });
    expect(balances(moved)).toEqual([84000, 86000]);
    expect(see(moved).money.available).toBe(84000);
    const there = and(start, ...placeGoal(start, 'pc', 'tfsa', { moved: false }, at()));
    expect(only(there)).toMatchObject({ holds: 36000, inside: false });
    expect(balances(there)).toEqual([120000, 50000]);
    const home = and(moved, ...placeGoal(moved, 'pc', undefined, { moved: true }, at()));
    expect(only(home)).toMatchObject({ holds: 36000, inside: true });
    expect(balances(home)).toEqual([120000, 50000]);
    expect(see(home).money.available).toBe(84000);
  });
});

describe('I bought it', () => {
  const pc = goal({ saved: 60000, target: 60000, weekly: 2000 });

  test('a new purchase: the goal pays what it has, the rest is from your week', () => {
    const start = world(settings(), account(), pc);
    const data = and(start, ...buyWithGoal(start, 'pc', { cents: 65000, accountId: 'chq', date: FRIDAY, categoryId: 'shopping' }, at()));
    expect(typed(data)).toMatchObject([{ cents: -65000, note: 'New PC', goal: { parts: [{ id: 'pc', cents: 60000 }] } }]);
    expect(only(data)).toMatchObject({ holds: 0, bought: true, week: 0, left: 0 });
    expect(see(data).week).toMatchObject({ allowance: see(start).week.allowance, spent: 5000 });
  });

  test('bought before it was full: nothing more is saved for it', () => {
    const start = world(settings(), account(), goal({ saved: 30000, target: 60000, weekly: 2000 }));
    const data = and(start, ...buyWithGoal(start, 'pc', { cents: 30000, accountId: 'chq', date: FRIDAY }, at()));
    expect(only(data)).toMatchObject({ holds: 0, bought: true, week: 0, ready: null });
    // Taken back to the shop, or it was a mistake: the goal has its money again, and goes on.
    const back = and(data, ...deleteTransaction(data, typed(data)[0]!.id));
    expect(only(back)).toMatchObject({ holds: 30000, bought: false, week: 2000 });
  });

  test('a goal without a price goes on after a purchase', () => {
    const start = world(settings(), account(), goal({ saved: 30000, weekly: 2000 }));
    const data = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: FRIDAY }, at()));
    expect(only(data)).toMatchObject({ holds: 20000, bought: false, week: 2000 });
  });

  test('one that is already in your activity', () => {
    const start = world(settings(), account(), pc, tx(FRIDAY, -55000, { id: 'shop', source: 'statement' }));
    const data = and(start, ...buyWithGoal(start, 'pc', { txId: 'shop' }, at()));
    expect(only(data)).toMatchObject({ holds: 5000, bought: true });
    expect(see(data).week.spent).toBe(0);
    expect(data.transaction.get('shop')!.cents).toBe(-55000);
    const undone = and(data, ...unlinkGoal(data, 'shop'));
    expect(only(undone)).toMatchObject({ holds: 60000, bought: false });
    expect(see(undone).week.spent).toBe(55000);
  });

  test('changing the price: the goal pays all of it while it can', () => {
    let data = world(settings(), account(), pc);
    data = and(data, ...buyWithGoal(data, 'pc', { cents: 50000, accountId: 'chq', date: FRIDAY }, at()));
    const { id } = typed(data)[0]!;
    const paid = (cents: number) => only(and(data, ...editTransaction(data, id, { cents }))).used;
    expect([paid(-52000), paid(-70000), paid(-40000)]).toEqual([52000, 60000, 40000]);
  });

  test('from your bank while the goal is in the TFSA', () => {
    const start = world(settings(), account(), tfsa({ balance: 70000 }), goal({ saved: 60000, target: 60000, accountId: 'tfsa' }));
    let data = and(start, ...buyWithGoal(start, 'pc', { cents: 60000, accountId: 'chq', date: FRIDAY }, at()));
    expect(only(data)).toMatchObject({ holds: 0, toMove: 60000 });
    expect(see(data).week.allowance).toBe(5000);
    data = and(data, ...movedBack(data, 'pc', at(SUNDAY)));
    expect(only(data, SUNDAY)).toMatchObject({ holds: 0, toMove: 0 });
    expect(balances(data, SUNDAY)).toEqual([120000, 10000]);
    expect(see(data, SUNDAY).week).toMatchObject({ allowance: 10000, spent: 0 });
    // Paid straight from where it was kept.
    const saver = world(settings(), account(), account({ id: 'save', type: 'savings', spendable: false, balance: 60000, order: 3 }), goal({ saved: 60000, accountId: 'save' }));
    expect(only(and(saver, ...buyWithGoal(saver, 'pc', { cents: 60000, accountId: 'save', date: FRIDAY }, at())))).toMatchObject({ holds: 0, toMove: 0 });
  });

  test('with cash the app did not know about, the week stays the same', () => {
    const start = world(settings(), account(), account({ id: 'cash', type: 'cash', bank: 'other', balance: 1000, order: 4 }), pc);
    const data = and(start, ...buyWithGoal(start, 'pc', { cents: 60000, accountId: 'cash', date: FRIDAY }, at()));
    // 10 of it was in the wallet. The rest came out of the bank, which will show it later.
    expect(only(data).holds).toBe(0);
    expect(see(data).money).toMatchObject({ accounts: 120000, goals: 59000, available: 61000 });
    expect(see(data).week).toMatchObject({ allowance: see(start).week.allowance, spent: 0 });
  });
});

describe('when money is tight', () => {
  test('a goal can cover a bill, only for what is missing', () => {
    const start = world(settings(), account({ balance: 50000 }), goal({ saved: 40000 }), repeat({ cadence: 'yearly', anchor: '2030-11-12', cents: 30000 }));
    expect(see(start).week.short).toEqual({ date: '2030-11-12', cents: 20000 });
    const data = and(start, ...coverFromGoal(start, at()));
    expect(see(data).week.short).toBeNull();
    expect(only(data).holds).toBe(20000);
    expect(coverFromGoal(data, at())).toEqual([]);
  });

  test('closing the account a goal is kept in: its money is with you now, or gone', () => {
    const start = world(settings(), account(), tfsa(), goal({ saved: 30000, accountId: 'tfsa', target: 60000 }));
    const here = and(start, ...deleteAccount(start, 'tfsa', { goals: 'keep' }));
    expect(only(here)).toMatchObject({ holds: 30000, inside: true });
    expect(see(here).money.available).toBe(90000);
    const gone = and(start, ...deleteAccount(start, 'tfsa', { goals: 'empty' }));
    expect(only(gone)).toMatchObject({ holds: 0, saved: 0, inside: true });
    expect(see(gone).money.available).toBe(120000);
  });

  test('closing the account you moved money from, or bought from, changes nothing in the goals', () => {
    let data = world(settings(), account(), account({ id: 'other', bank: 'bmo', balance: 90000, order: 3 }), tfsa(), goal({ accountId: 'tfsa', target: 60000, saved: 10000, weekly: 2000 }));
    data = and(data, ...putAway(data, at()));
    data = and(data, ...quickAdd(data, { cents: 5000, accountId: 'chq', date: FRIDAY }, ++clock));
    data = and(data, ...buyWithGoal(data, 'pc', { txId: typed(data).at(-1)!.id }, at()));
    const before = only(data);
    const after = only(and(data, ...deleteAccount(data, 'chq')));
    expect(before).toMatchObject({ holds: 7000, saved: 12000, used: 5000 });
    expect(after).toMatchObject({ holds: 7000, saved: 12000, used: 5000, bought: true });
  });
});
