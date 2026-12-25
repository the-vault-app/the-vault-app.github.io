import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { mostIn } from '../../src/core/goals';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { deleteAccount, deleteTransaction, editTransaction, quickAdd, setBalances } from '../../src/data/actions';
import { buyWithGoal, linkMove, moveMoney, movedBack, placeGoal, putAway, saveGoal, skipWeek, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, settings, world } from '../fixtures/world';

/** Things you do to a goal in an order nobody plans for. Found by GPT's review, each one rebuilt here first. */
const day = (n: number): ISODate => addDays(FRIDAY, n);
let clock = 5000;
const at = (n: number) => ({ today: day(n), now: ++clock });
const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const chq = (more = {}) => account({ balance: 100000, balanceDate: day(0), balanceAt: 100, ...more });
const tfsa = (more = {}) => account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, balanceDate: day(0), balanceAt: 100, order: 5, ...more });
const line = (n: number, cents: number, type: string, text = ''): ParsedLine => ({ date: day(n), type, text, cents });
const invest = (n: number, cents: number) => line(n, cents, 'Investissement', 'Wealthsimple');
const shop = (n: number, cents: number, name = 'Boutique Zed') => line(n, cents, 'Achat point de vente', `Xpos ${name} 204 Magog QCCA`);
const read = (data: VaultData, from: number, to: number, opening: number, lines: ParsedLine[]) => {
  const statement: ParsedStatement = { bank: 'scotia', type: 'chequing', from: day(from), to: day(to), opening, closing: opening + lines.reduce((all, { cents }) => all + cents, 0), offBy: 0, lines };
  return and(data, ...saveReview(reviewStatement(statement, data, { hash: `h${++clock}`, at: ++clock })));
};
const see = (data: VaultData, n: number) => summarize(data, day(n));
const one = (data: VaultData, n: number) => see(data, n).goals[0]!;
const balance = (data: VaultData, id: string, n: number) => see(data, n).accounts.find(({ account }) => account.id === id)!.balance;
const typed = (data: VaultData) => [...data.transaction.values()];

describe('the goal is in the TFSA, and you bought from your bank', () => {
  const start = world(settings(), chq(), tfsa(), goal({ saved: 10000, accountId: 'tfsa' }));
  const bought = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));

  test('the bank shows the money back before you say so: that line is the one', () => {
    const data = read(bought, 0, 3, 100000, [shop(1, -10000), invest(2, 10000)]);
    expect(one(data, 4).toMove).toBe(10000);
    const back = and(data, ...movedBack(data, 'pc', at(4)));
    expect(balance(back, 'chq', 4)).toBe(100000);
    expect(balance(back, 'tfsa', 4)).toBe(40000);
    expect(one(back, 4)).toMatchObject({ holds: 0, toMove: 0 });
    // It never was income.
    expect(typed(back).find(({ cents }) => cents === 10000)).toMatchObject({ kind: 'transfer', source: 'statement' });
  });

  test('money back, then the purchase wasn’t for the goal: what came back is still the goal’s', () => {
    const back = and(bought, ...movedBack(bought, 'pc', at(2)));
    const buy = typed(back).find(({ cents }) => cents === -10000)!;
    const not = and(back, ...unlinkGoal(back, buy.id));
    expect(one(not, 3)).toMatchObject({ holds: 10000, toMove: 0 });
    expect(see(not, 3).money).toMatchObject({ available: 90000, goals: 10000 });
    // Bought for real this time: it's there already, nothing has to move.
    const again = and(not, ...buyWithGoal(not, 'pc', { txId: buy.id }, at(3)));
    expect(one(again, 3)).toMatchObject({ holds: 0, toMove: 0 });
    expect(see(again, 3).money).toMatchObject({ available: 100000, goals: 0 });
  });

  test('closing the account it came back to doesn’t ask for it again', () => {
    const two = and(start, account({ id: 'bmo', bank: 'bmo', balance: 30000, balanceDate: day(0), balanceAt: 100, order: 2 }));
    let data = and(two, ...buyWithGoal(two, 'pc', { cents: 10000, accountId: 'bmo', date: day(1), categoryId: 'shopping' }, at(1)));
    data = and(data, ...movedBack(data, 'pc', at(2)));
    expect(balance(data, 'tfsa', 3)).toBe(40000);
    for (const id of ['chq', 'bmo']) {
      const closed = and(data, ...deleteAccount(data, id));
      expect(one(closed, 3)).toMatchObject({ holds: 0, toMove: 0 });
      expect(balance(closed, 'tfsa', 3)).toBe(40000);
      expect(see(closed, 3).money.goals).toBe(0);
    }
  });
});

test('closing the account you moved money from: the TFSA still has it', () => {
  const start = world(settings(), chq(), account({ id: 'bmo', bank: 'bmo', balance: 30000, order: 2 }), tfsa(), goal({ weekly: 2000, target: 60000, accountId: 'tfsa' }));
  const data = and(start, ...putAway(start, at(1)));
  expect(balance(data, 'tfsa', 2)).toBe(52000);
  const closed = and(data, ...deleteAccount(data, 'chq'));
  expect(balance(closed, 'tfsa', 2)).toBe(52000);
  expect(one(closed, 2).holds).toBe(2000);
});

test('bought in the afternoon, after the balance you typed that day: the bank’s line for it still counts', () => {
  const start = world(settings(), chq(), goal({ saved: 10000 }));
  const forGoal = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: day(0), categoryId: 'shopping' }, at(0)));
  const other = and(start, ...quickAdd(start, { cents: 10000, accountId: 'chq', date: day(0), categoryId: 'shopping' }, ++clock));
  for (const data of [forGoal, other]) {
    expect(balance(data, 'chq', 0)).toBe(90000);
    const after = read(data, -5, 0, 100000, [shop(0, -10000)]);
    expect(balance(after, 'chq', 0)).toBe(90000);
    expect(see(after, 0).money).toEqual(see(data, 0).money);
  }
});

test('putting money in, changed to less and back again: the goal has what it had', () => {
  const start = world(settings(), chq(), tfsa(), goal({ accountId: 'tfsa' }));
  let data = and(start, ...moveMoney(start, 'pc', 10000, at(0)));
  data = and(data, ...buyWithGoal(data, 'pc', { cents: 10000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));
  const move = typed(data).find((tx) => tx.goal?.with)!;
  const less = and(data, ...editTransaction(data, move.id, { cents: -1000 }));
  expect(one(less, 2).holds).toBe(0);
  const back = and(less, ...editTransaction(less, move.id, { cents: -10000 }));
  expect(one(back, 2)).toMatchObject({ saved: 10000, used: 10000, holds: 0 });
  // What goes in later is the goal's, whatever was missing before.
  const more = and(less, ...moveMoney(less, 'pc', 5000, at(2)));
  expect(one(more, 2).holds).toBe(5000);
});

test('the bank shows the move first, and there is nothing left for another one: it still asks about that line', () => {
  const start = world(settings(), chq({ balance: 10000, balanceDate: day(-1) }), tfsa(), goal({ weekly: 10000, target: 60000, accountId: 'tfsa' }));
  const data = read(start, 0, 1, 10000, [invest(1, -10000)]);
  const { found } = see(data, 2);
  expect(found?.parts).toEqual([{ id: 'pc', cents: 10000 }]);
  const linked = and(data, ...linkMove(data, found!.tx.id, at(2)));
  expect(one(linked, 2)).toMatchObject({ holds: 10000, week: 0, put: 10000 });
  expect(balance(linked, 'chq', 2)).toBe(0);
  expect(see(linked, 2).found).toBeNull();
});

test('bought with cash the bank shows you took out before: it comes off once', () => {
  const start = world(settings(), chq({ balanceDate: day(-1) }), goal({ saved: 10000 }));
  for (const data of [
    and(start, ...buyWithGoal(start, 'pc', { cents: 10000, date: day(3), categoryId: 'shopping' }, at(3))),
  ]) {
    expect(see(data, 3).money.available).toBe(90000);
    const after = read(data, 0, 3, 100000, [line(2, -10000, 'Retrait GAB', 'Magog QC')]);
    expect(balance(after, 'chq', 4)).toBe(90000);
    expect(see(after, 4).money.available).toBe(90000);
  }
});

test('less went in than planned: the split of the pay says so too', () => {
  const start = world(settings({ mode: 'pay', pay: { cents: 50000, cadence: 'weekly', anchor: FRIDAY, accountId: 'chq' } }), chq({ balance: 400000 }), tfsa(), goal({ weekly: 10000, target: 60000, accountId: 'tfsa' }));
  const data = and(start, ...putAway(start, at(0)));
  expect(see(data, 1).split).toMatchObject({ goals: 10000, you: 40000 });
  const move = typed(data).find((tx) => tx.goal?.with)!;
  const less = and(data, ...editTransaction(data, move.id, { cents: -4000 }));
  expect(one(less, 1)).toMatchObject({ holds: 4000, put: 4000, week: 0 });
  expect(see(less, 1).split).toMatchObject({ goals: 4000, you: 46000 });
});

test('a goal without a price that paid for something, then gets one: it still needs the rest', () => {
  const start = world(settings(), chq(), goal());
  let data = and(start, ...moveMoney(start, 'pc', 10000, at(0)));
  data = and(data, ...buyWithGoal(data, 'pc', { cents: 8000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));
  data = and(data, ...saveGoal(data, { name: 'New PC', target: 10000, weekly: 2000 }, at(2), 'pc'));
  expect(one(data, 2)).toMatchObject({ holds: 2000, left: 8000, bought: false });
  expect(see(data, 9).goals[0]!.week).toBe(2000);
});

test('the balance was typed weeks ago, after the money came back: it still asks', () => {
  const start = world(settings(), chq(), tfsa(), goal({ saved: 10000, accountId: 'tfsa' }));
  let data = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));
  data = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 100000 }], at(3)));
  expect(nudges(data, see(data, 12), 0).find(({ id }) => id === 'goal-back')).toMatchObject({ unsure: true });
  data = and(data, ...movedBack(data, 'pc', at(12), { inBalance: true }));
  expect(balance(data, 'chq', 12)).toBe(100000);
  // What came in without a name has one now.
  expect(typed(data).filter(({ source }) => source === 'adjustment')).toEqual([]);
});

test('something else came in before you typed the balance: the biggest gap is the one', () => {
  const start = world(settings(), chq({ balanceDate: day(-3) }), tfsa(), goal({ weekly: 4000, target: 60000, accountId: 'tfsa' }));
  // 12 went missing on Friday. By Sunday 40 had moved, and 1 had come in.
  let data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 98800 }], at(0)));
  data = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 94900 }], at(2)));
  data = and(data, ...putAway(data, at(3), { inBalance: true }));
  expect(typed(data).filter(({ source }) => source === 'adjustment').map(({ cents }) => cents)).toEqual([-1200]);
});

test('setBalances after money came back leaves the goal alone', () => {
  const start = world(settings(), chq(), tfsa(), goal({ saved: 10000, accountId: 'tfsa' }));
  let data = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));
  data = and(data, ...setBalances(data, [{ accountId: 'chq', cents: 100000 }], at(2)));
  data = and(data, ...movedBack(data, 'pc', at(3), { inBalance: true }));
  expect(balance(data, 'chq', 3)).toBe(100000);
  expect(one(data, 3)).toMatchObject({ holds: 0, toMove: 0 });
});

// --- The second look ------------------------------------------------------------

const buy = (data: VaultData, cents: number, n: number, on = n) => and(data, ...buyWithGoal(data, 'pc', { cents, accountId: 'chq', date: day(on), categoryId: 'shopping' }, at(n)));
const gaps = (data: VaultData) => typed(data).filter(({ source }) => source === 'adjustment').map(({ cents }) => cents);

test('the goal pays less of it since the statement: removing the statement doesn’t change that', () => {
  const start = world(settings(), chq({ balanceDate: day(-1) }), goal({ saved: 10000 }));
  let data = read(buy(start, 10000, 0), 0, 1, 100000, [shop(0, -10000)]);
  const { id } = typed(data)[0]!;
  data = and(data, ...unlinkGoal(data, id));
  data = and(data, ...moveMoney(data, 'pc', -6000, at(2)));
  data = and(data, ...buyWithGoal(data, 'pc', { txId: id }, at(2)));
  expect(one(data, 2)).toMatchObject({ used: 4000, holds: 0 });
  const back = and(data, ...undoImport([...data.import.values()][0]!, data));
  expect(one(back, 2)).toMatchObject({ used: 4000, saved: 4000, holds: 0 });
  expect(see(back, 2).week.spent).toBe(6000);
});

describe('something you add late explains money that was "not tracked"', () => {
  const start = world(settings(), chq(), goal({ saved: 10000 }));
  const gone = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 90000 }], at(3)));

  test('delete it, and that money is not tracked again', () => {
    expect(see(gone, 3).week.spent).toBe(10000);
    const late = buy(gone, 10000, 3, 2);
    expect(gaps(late)).toEqual([]);
    const tx = typed(late).find(({ source }) => source === 'quick')!;
    const deleted = and(late, ...deleteTransaction(late, tx.id));
    expect(gaps(deleted)).toEqual([-10000]);
    expect(see(deleted, 3).week).toEqual(see(gone, 3).week);
    // Only a part of it was.
    const coffee = and(gone, ...quickAdd(gone, { cents: 4000, accountId: 'chq', date: day(2) }, ++clock));
    expect(gaps(coffee)).toEqual([-6000]);
    const [added] = typed(coffee).filter(({ source }) => source === 'quick');
    expect(gaps(and(coffee, ...deleteTransaction(coffee, added!.id)))).toEqual([-10000]);
  });

  test('correct its amount, and the rest is what is not tracked', () => {
    const coffee = and(gone, ...quickAdd(gone, { cents: 4000, accountId: 'chq', date: day(2) }, ++clock));
    const [added] = typed(coffee).filter(({ source }) => source === 'quick');
    const more = and(coffee, ...editTransaction(coffee, added!.id, { cents: -7000 }));
    expect(gaps(more)).toEqual([-3000]);
    expect(see(more, 3).week.spent).toBe(10000);
    // Bought after that balance: it comes off it, and nothing was explained.
    const after = and(more, ...editTransaction(more, added!.id, { date: day(4) }));
    expect(gaps(after)).toEqual([-10000]);
    expect(balance(after, 'chq', 4)).toBe(83000);
    // Its category says nothing about when.
    expect(gaps(and(more, ...editTransaction(more, added!.id, { categoryId: 'fun' })))).toEqual([-3000]);
  });

  test('a statement for those days came in: then nothing is missing anymore', () => {
    const coffee = and(gone, ...quickAdd(gone, { cents: 4000, accountId: 'chq', date: day(2) }, ++clock));
    const full = read(coffee, 1, 3, 100000, [shop(1, -10000)]);
    const [added] = typed(full).filter(({ source }) => source === 'quick');
    expect(gaps(and(full, ...deleteTransaction(full, added!.id)))).toEqual([]);
  });
});

test('moved to the TFSA and typed after, with nothing left for more: by hand it can still go in', () => {
  const start = world(settings(), chq({ balance: 10000 }), tfsa(), goal({ weekly: 10000, target: 60000, accountId: 'tfsa' }));
  const data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 0 }], at(1)));
  expect(see(data, 1).week.free).toBe(0);
  expect(mostIn(see(data, 1), one(data, 1))).toBe(10000);
  // Not in the balance: then there's nothing to move.
  expect(moveMoney(data, 'pc', 10000, at(1))).toEqual([]);
  const put = and(data, ...moveMoney(data, 'pc', 10000, at(1), { inBalance: true }));
  expect(one(put, 1)).toMatchObject({ holds: 10000, put: 10000, week: 0 });
  expect([balance(put, 'chq', 1), balance(put, 'tfsa', 1)]).toEqual([0, 60000]);
  expect(gaps(put)).toEqual([]);
});

test('kept in another account from now on, while its money is in your bank: that moves too', () => {
  const start = world(settings(), chq(), tfsa(), account({ id: 'other', type: 'tfsa', bank: 'other', balance: 0, balanceDate: day(0), order: 6 }), goal({ saved: 10000, returned: 10000, accountId: 'tfsa' }));
  expect(see(start, 1).money).toMatchObject({ available: 90000, goals: 10000 });
  const data = and(start, ...placeGoal(start, 'pc', 'other', { moved: true }, at(1)));
  expect(['chq', 'tfsa', 'other'].map((id) => balance(data, id, 1))).toEqual([90000, 50000, 10000]);
  expect(see(data, 1).money).toMatchObject({ available: 90000, goals: 0 });
  expect(one(data, 1)).toMatchObject({ holds: 10000, here: 0 });
});

test('the card you bought it with is gone: its money can still come back', () => {
  const start = world(settings(), chq(), tfsa(), account({ id: 'card', type: 'card', balance: 0, carried: 0, balanceDate: day(0), order: 2 }), goal({ saved: 10000, target: 10000, accountId: 'tfsa' }));
  let data = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'card', date: day(1), categoryId: 'shopping' }, at(1)));
  data = and(data, ...deleteAccount(data, 'card'));
  expect(one(data, 2)).toMatchObject({ toMove: 10000, toMoveFrom: 'tfsa' });
  data = and(data, ...movedBack(data, 'pc', at(2)));
  expect(one(data, 2)).toMatchObject({ holds: 0, toMove: 0 });
  expect([balance(data, 'chq', 2), balance(data, 'tfsa', 2)]).toEqual([110000, 40000]);
});

test('typed late, and the bank has it a day later: it was in the balance, and still is', () => {
  const start = world(settings(), chq(), goal());
  let data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 90000 }], at(3)));
  data = and(data, ...quickAdd(data, { cents: 10000, accountId: 'chq', date: day(2) }, ++clock));
  expect(balance(data, 'chq', 3)).toBe(90000);
  expect(balance(read(data, 1, 3, 100000, [shop(3, -10000)]), 'chq', 3)).toBe(90000);
});

test('two moves in one week, one corrected or deleted: the other one still counts', () => {
  const start = world(settings(), chq(), tfsa(), goal({ weekly: 10000, target: 60000, accountId: 'tfsa' }));
  let data = and(start, ...moveMoney(start, 'pc', 4000, at(0)));
  data = and(data, ...moveMoney(data, 'pc', 6000, at(0)));
  const second = typed(data).find(({ cents }) => cents === -6000)!;
  expect(one(and(data, ...editTransaction(data, second.id, { cents: -2000 })), 1)).toMatchObject({ holds: 6000, put: 6000, week: 4000 });
  expect(one(and(data, ...deleteTransaction(data, second.id)), 1)).toMatchObject({ holds: 4000, put: 4000, week: 6000 });
  // More than the week asked for doesn't count for it, so taking a part of that back changes nothing.
  const extra = and(data, ...moveMoney(data, 'pc', 5000, at(1)));
  const third = typed(extra).find(({ cents }) => cents === -5000)!;
  expect(one(extra, 1)).toMatchObject({ holds: 15000, put: 10000, week: 0 });
  expect(one(and(extra, ...deleteTransaction(extra, third.id)), 1)).toMatchObject({ holds: 10000, put: 10000, week: 0 });
});

test('cash from a machine paid for it: other purchases of that week count as always', () => {
  const start = world(settings(), chq({ balanceDate: day(-1) }), goal({ saved: 10000 }));
  let data = read(start, 0, 1, 100000, [line(1, -10000, 'Retrait GAB', 'Magog QC')]);
  data = and(data, ...buyWithGoal(data, 'pc', { cents: 10000, date: day(2), categoryId: 'shopping' }, at(2)));
  const before = see(data, 3).week;
  data = and(data, ...quickAdd(data, { cents: 4000, accountId: 'chq', date: day(3), categoryId: 'food' }, ++clock));
  expect(see(data, 3).week).toMatchObject({ allowance: before.allowance, spent: 4000, safe: before.safe - 4000 });
});

test('a statement that ends before money went missing doesn’t explain it', () => {
  const start = world(settings(), chq({ balanceDate: day(-1) }), goal());
  const data = and(start, ...setBalances(start, [{ accountId: 'chq', cents: 90000 }], at(3)));
  expect(gaps(data)).toEqual([-10000]);
  expect(gaps(read(data, -4, -1, 100000, []))).toEqual([-10000]);
  // One that shows a part of it leaves the rest.
  expect(gaps(read(data, 0, 2, 100000, [shop(1, -3000)]))).toEqual([-7000]);
});

describe('a week counts what its moves say, in their order', () => {
  const start = world(settings(), chq(), tfsa(), goal({ weekly: 10000, saved: 20000, target: 90000, accountId: 'tfsa' }));
  const last = (data: VaultData) => typed(data).at(-1)!.id;
  const without = (data: VaultData, id: string) => one(and(data, ...deleteTransaction(data, id)), 0);

  test('money taken out and put back gives the week nothing', () => {
    const out = and(start, ...moveMoney(start, 'pc', -6000, at(0)));
    expect(without(out, last(out))).toMatchObject({ holds: 20000, put: 0, week: 10000 });
    expect(one(and(out, ...editTransaction(out, last(out), { cents: 1000 })), 0)).toMatchObject({ holds: 19000, put: 0, week: 10000 });
  });

  test('put in, then a part of it taken out', () => {
    const data = and(start, ...moveMoney(start, 'pc', 10000, at(0)));
    const id = last(data);
    const both = and(data, ...moveMoney(data, 'pc', -3000, at(0)));
    expect(one(both, 0)).toMatchObject({ holds: 27000, put: 7000 });
    expect(without(both, typed(both).find(({ cents }) => cents > 0)!.id)).toMatchObject({ holds: 30000, put: 10000 });
    expect(without(both, id)).toMatchObject({ holds: 17000, put: 0 });
  });

  test('a goal that only moved to another place got nothing for it', () => {
    const inside = world(settings(), chq(), tfsa(), goal({ weekly: 10000, saved: 20000, target: 90000 }));
    let data = and(inside, ...moveMoney(inside, 'pc', 4000, at(0)));
    data = and(data, ...placeGoal(data, 'pc', 'tfsa', { moved: true }, at(0)));
    expect(one(data, 0)).toMatchObject({ holds: 24000, put: 4000, week: 6000 });
    const more = and(data, ...moveMoney(data, 'pc', 2000, at(0)));
    expect(without(more, typed(more).find(({ cents }) => cents === -2000)!.id)).toMatchObject({ holds: 24000, put: 4000, week: 6000 });
  });
});

test('not this week, then something by hand that you delete: it doesn’t ask again', () => {
  const start = world(settings(), chq(), tfsa(), goal({ weekly: 10000, target: 90000, accountId: 'tfsa' }));
  const no = and(start, ...skipWeek(start, at(0)));
  const hand = and(no, ...moveMoney(no, 'pc', 2000, at(0)));
  expect(one(and(hand, ...deleteTransaction(hand, typed(hand).at(-1)!.id)), 0)).toMatchObject({ holds: 0, week: 0 });
  // A yes that didn't happen does ask again.
  const yes = and(start, ...putAway(start, at(0)));
  expect(one(yes, 0)).toMatchObject({ holds: 10000, week: 0 });
  expect(one(and(yes, ...deleteTransaction(yes, typed(yes).at(-1)!.id)), 0)).toMatchObject({ holds: 0, week: 10000 });
});

test('the purchase that finished it is deleted: an older one doesn’t make it bought', () => {
  const start = world(settings(), chq(), goal({ saved: 30000 }));
  const first = buy(start, 5000, 0);
  expect(one(first, 0)).toMatchObject({ bought: false, holds: 25000 });
  const priced = and(first, ...saveGoal(first, { name: 'PC', target: 60000 }, at(1), 'pc'));
  const second = buy(priced, 25000, 1);
  expect(one(second, 1)).toMatchObject({ bought: true, holds: 0 });
  const tx = typed(second).find(({ cents }) => cents === -25000)!;
  for (const undone of [and(second, ...deleteTransaction(second, tx.id)), and(second, ...unlinkGoal(second, tx.id))]) expect(one(undone, 1)).toMatchObject({ bought: false, holds: 25000, left: 35000 });
  // The bank's line, and closing that account, leave it bought.
  const full = read(second, 0, 2, 100000, [shop(0, -5000), shop(2, -25000)]);
  expect(one(full, 2)).toMatchObject({ bought: true, holds: 0 });
  expect(one(and(full, ...deleteAccount(full, 'chq')), 2)).toMatchObject({ bought: true, holds: 0 });
});

test('a purchase on one card is not a transfer of the same price from another account', () => {
  const start = world(settings(), chq(), account({ id: 'bmo', bank: 'bmo', balanceDate: day(0), order: 1, last4: '3333' }), goal());
  const data = and(start, ...quickAdd(start, { cents: 1000, accountId: 'bmo', date: day(1) }, ++clock));
  const after = read(data, 1, 4, 100000, [line(3, -1000, 'Virement', 'WEALTHSIMPLE')]);
  expect(balance(after, 'bmo', 4)).toBe(balance(data, 'bmo', 4));
});

describe('bought in cash with a goal: held back until your bank shows it', () => {
  const start = world(settings(), chq(), goal({ saved: 10000 }));
  const cash = (data: VaultData, n: number, on = n) => and(data, ...buyWithGoal(data, 'pc', { cents: 10000, date: day(on), categoryId: 'shopping' }, at(n)));
  const type = (data: VaultData, n: number, chqNow: number, more: { accountId: string; cents: number }[] = []) => and(data, ...setBalances(data, [{ accountId: 'chq', cents: chqNow }, ...more], at(n)));
  const money = (data: VaultData, n: number) => [see(data, n).money.available, see(data, n).week.spent];

  test('a new balance that felt it', () => {
    const data = cash(start, 1);
    expect(money(data, 1)).toEqual([90000, 0]);
    expect(money(type(data, 3, 90000), 3)).toEqual([90000, 0]);
    // More went out than that.
    expect(money(type(data, 3, 85000), 3)).toEqual([85000, 5000]);
  });

  test('a new balance with nothing missing: it was money you had on you', () => {
    expect(money(type(cash(start, 1), 3, 100000), 3)).toEqual([100000, 0]);
  });

  test('the balance first, then what you bought', () => {
    expect(money(cash(type(start, 3, 90000), 3, 2), 3)).toEqual([90000, 0]);
  });

  test('two banks: it can still be missing from the other one', () => {
    const both = cash(and(start, account({ id: 'bmo', bank: 'bmo', balance: 50000, balanceDate: day(0), order: 1 })), 1);
    const one = type(both, 3, 100000);
    expect(money(one, 3)).toEqual([140000, 0]);
    expect(money(type(one, 4, 100000, [{ accountId: 'bmo', cents: 40000 }]), 4)).toEqual([140000, 0]);
    expect(money(type(one, 4, 100000, [{ accountId: 'bmo', cents: 50000 }]), 4)).toEqual([150000, 0]);
  });
});
