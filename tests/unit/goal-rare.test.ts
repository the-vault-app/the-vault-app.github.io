import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { deleteAccount, editTransaction, quickAdd, setBalances } from '../../src/data/actions';
import { buyWithGoal, linkMove, moveMoney, movedBack, putAway, saveGoal, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview } from '../../src/sources/ingest';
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
