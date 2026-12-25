import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { deleteAccount, deleteTransaction, editTransaction, quickAdd, setBalances } from '../../src/data/actions';
import { buyWithGoal, moveMoney, movedBack, placeGoal, putAway, saveGoal, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, settings, world } from '../fixtures/world';

/** Found by GPT's third look at the goals, each one rebuilt here first. */
const day = (n: number): ISODate => addDays(FRIDAY, n);
let clock = 5000;
const at = (n: number) => ({ today: day(n), now: ++clock });
const plan = settings({ target: day(27) });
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
const one = (data: VaultData, n: number, id = 'pc') => see(data, n).goals.find((view) => view.goal.id === id)!;
const balance = (data: VaultData, id: string, n: number) => see(data, n).accounts.find(({ account }) => account.id === id)!.balance;
const all = (data: VaultData) => [...data.transaction.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
const typed = (data: VaultData, ...cents: number[]) => cents.map((amount) => all(data).find((tx) => tx.cents === amount && tx.source !== 'adjustment')!);
const untracked = (data: VaultData) => all(data).filter(({ source }) => source === 'adjustment').map(({ cents }) => cents);
const type = (data: VaultData, n: number, cents: number, more: { accountId: string; cents: number }[] = []) => and(data, ...setBalances(data, [{ accountId: 'chq', cents }, ...more], at(n)));
const spend = (data: VaultData, n: number, cents: number, on = n) => and(data, ...quickAdd(data, { cents, accountId: 'chq', date: day(on), categoryId: 'fun' }, at(n).now));
const week = (data: VaultData, n: number) => [see(data, n).week.spent, see(data, n).week.safe];

test('1. bought today, before the balance you typed today', () => {
  const start = type(world(plan, chq(), goal({ saved: 10000 })), 1, 90000);
  const buy = (inBalance: boolean) => and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1), { inBalance }));
  expect(balance(buy(true), 'chq', 1)).toBe(90000);
  expect(untracked(buy(true))).toEqual([]);
  expect(week(buy(true), 1)).toEqual([0, 22500]);
  // After it: the bank doesn't have it yet, and what was missing is something else.
  expect(balance(buy(false), 'chq', 1)).toBe(80000);
  expect(untracked(buy(false))).toEqual([-10000]);
});

describe('2. something you typed is corrected after a balance that had felt it', () => {
  const start = world(plan, chq());
  const wrong = (cents: number, now: number) => type(spend(start, 1, cents), 2, now);
  const fix = (data: VaultData, from: number, to: number) => and(data, ...editTransaction(data, typed(data, -from)[0]!.id, { cents: -to }));

  test('it cost more: the rest isn’t missing anymore', () => {
    const data = wrong(4000, 94000);
    expect(untracked(data)).toEqual([-2000]);
    const fixed = fix(data, 4000, 6000);
    expect(untracked(fixed)).toEqual([]);
    expect(week(fixed, 2)).toEqual([6000, 19000]);
    // And back again.
    expect(untracked(fix(fixed, 6000, 4000))).toEqual([-2000]);
    expect(untracked(and(fixed, ...deleteTransaction(fixed, typed(fixed, -6000)[0]!.id)))).toEqual([-6000]);
  });

  test('it cost less: more is missing', () => {
    const data = wrong(4000, 94000);
    expect(untracked(fix(data, 4000, 3000))).toEqual([-3000]);
    expect(untracked(fix(fix(data, 4000, 3000), 3000, 4000))).toEqual([-2000]);
  });

  test('it never happened: the money that seemed to come from nowhere didn’t', () => {
    const data = wrong(4000, 100000);
    expect(untracked(data)).toEqual([4000]);
    expect(untracked(and(data, ...deleteTransaction(data, typed(data, -4000)[0]!.id)))).toEqual([]);
  });

  test('nothing was missing: only the purchase changes', () => {
    const data = wrong(4000, 96000);
    expect(untracked(fix(data, 4000, 5000))).toEqual([]);
    expect(untracked(fix(data, 4000, 3000))).toEqual([]);
  });

  test('typed after the balance, it was never in it', () => {
    const data = spend(type(start, 2, 90000), 2, 4000, 1);
    expect(untracked(data)).toEqual([-6000]);
    expect(untracked(fix(data, 4000, 5000))).toEqual([-5000]);
    expect(untracked(and(data, ...deleteTransaction(data, typed(data, -4000)[0]!.id)))).toEqual([-10000]);
  });
});

test('4. the wallet is confirmed empty too: the goal still paid it', () => {
  const start = world(plan, chq(), account({ id: 'cash', type: 'cash', bank: 'other', balance: 0, balanceDate: day(0), balanceAt: 100, order: 3 }), goal({ saved: 10000 }));
  const data = and(start, ...buyWithGoal(start, 'pc', { cents: 10000, accountId: 'cash', date: day(1), categoryId: 'shopping' }, at(1)));
  expect(week(type(data, 2, 90000), 2)).toEqual([0, 22500]);
  expect(week(type(data, 2, 90000, [{ accountId: 'cash', cents: 0 }]), 2)).toEqual([0, 22500]);
  // The wallet first, the bank a day later.
  const wallet = and(data, ...setBalances(data, [{ accountId: 'cash', cents: 0 }], at(2)));
  expect(see(wallet, 2).money.available).toBe(90000);
  expect(week(type(wallet, 3, 90000), 3)).toEqual([0, 22500]);
});

test('5. a purchase of the same price doesn’t take the line of the money you moved', () => {
  const start = world(plan, chq(), tfsa(), goal({ accountId: 'tfsa' }));
  const moved = and(start, ...moveMoney(start, 'pc', 10000, at(0)));
  let data = spend(moved, 2, 10000);
  data = read(data, 1, 2, 100000, [invest(2, -10000)]);
  data = read(data, 3, 5, 90000, [shop(3, -10000)]);
  expect(balance(data, 'chq', 6)).toBe(80000);
  expect(all(data).map(({ kind, source }) => `${kind} ${source}`).sort()).toEqual(['expense statement', 'transfer statement']);
  expect(one(data, 6).holds).toBe(10000);
});

describe('6. kept somewhere else, but the money didn’t move after all', () => {
  const start = world(plan, chq(), tfsa(), goal({ saved: 10000 }));
  const placed = and(start, ...placeGoal(start, 'pc', 'tfsa', { moved: true }, at(1)));
  const is = (data: VaultData, n: number) => [one(data, n).holds, one(data, n).goal.accountId, see(data, n).money.available, balance(data, 'chq', n), balance(data, 'tfsa', n)];

  test('deleted: it’s still in your bank', () => {
    expect(is(placed, 1)).toEqual([10000, 'tfsa', 90000, 90000, 60000]);
    const [tx] = typed(placed, -10000);
    expect(is(and(placed, ...deleteTransaction(placed, tx!.id)), 1)).toEqual(is(start, 1));
  });

  test('the bank’s line wasn’t that', () => {
    const data = read(placed, 1, 3, 100000, [invest(2, -10000)]);
    const [tx] = typed(data, -10000);
    expect(is(and(data, ...unlinkGoal(data, tx!.id)), 4)).toEqual([10000, undefined, 80000, 90000, 50000]);
  });

  test('less of it moved: the rest is the goal’s, in your bank', () => {
    const [tx] = typed(placed, -10000);
    const less = and(placed, ...editTransaction(placed, tx!.id, { cents: -6000 }));
    expect(is(less, 1)).toEqual([10000, 'tfsa', 90000, 94000, 56000]);
    expect(is(and(less, ...editTransaction(less, tx!.id, { cents: -10000 })), 1)).toEqual(is(placed, 1));
    expect(is(and(less, ...deleteTransaction(less, tx!.id)), 1)).toEqual(is(start, 1));
  });

  test('back to your bank, and not after all', () => {
    const back = and(placed, ...placeGoal(placed, 'pc', undefined, { moved: true }, at(2)));
    expect(is(back, 2)).toEqual([10000, undefined, 90000, 100000, 50000]);
    const [tx] = typed(back, 10000);
    expect(is(and(back, ...deleteTransaction(back, tx!.id)), 2)).toEqual(is(placed, 2));
  });

  test('from one to the other, and one of the two didn’t happen', () => {
    const two = and(placed, tfsa({ id: 'fhsa', balance: 0, order: 6 }));
    const other = and(two, ...placeGoal(two, 'pc', 'fhsa', { moved: true }, at(2)));
    expect([balance(other, 'tfsa', 2), balance(other, 'fhsa', 2)]).toEqual([50000, 10000]);
    const into = all(other).find(({ goal }) => goal?.with === 'fhsa')!;
    expect(is(and(other, ...deleteTransaction(other, into.id)), 2)).toEqual([10000, undefined, 90000, 100000, 50000]);
    const out = typed(other, 10000)[0]!;
    const kept = and(other, ...deleteTransaction(other, out.id));
    expect([one(kept, 2).holds, one(kept, 2).goal.accountId, balance(kept, 'fhsa', 2)]).toEqual([10000, 'fhsa', 10000]);
  });
});

describe('7. one move for two goals, corrected', () => {
  const start = world(plan, chq(), tfsa(), goal({ weekly: 6000, accountId: 'tfsa' }), goal({ id: 'trip', name: 'Trip', weekly: 4000, accountId: 'tfsa', createdAt: 2 }));
  const data = and(start, ...putAway(start, at(0)));
  const [tx] = typed(data, -10000);
  const to = (from: VaultData, cents: number) => and(from, ...editTransaction(from, tx!.id, { cents: -cents }));
  const holds = (of: VaultData) => ['pc', 'trip'].map((id) => one(of, 1, id).holds);
  const asks = (of: VaultData) => see(of, 1).goals.filter(({ week: gets }) => gets > 0).map(({ goal: { id }, week: gets }) => `${id} ${gets}`);

  test('less, and back to what it was', () => {
    expect(holds(data)).toEqual([6000, 4000]);
    expect(holds(to(data, 6000))).toEqual([6000, 0]);
    expect(asks(to(data, 6000))).toEqual(['trip 4000']);
    const back = to(to(to(data, 6000), 3000), 10000);
    expect(holds(back)).toEqual([6000, 4000]);
    expect(asks(back)).toEqual([]);
    expect(week(back, 1)).toEqual(week(data, 1));
  });

  test('the bank’s line has it, and is taken out again', () => {
    const less = to(data, 6000);
    expect(holds(and(less, ...deleteTransaction(less, tx!.id)))).toEqual([0, 0]);
    expect(asks(and(less, ...deleteTransaction(less, tx!.id)))).toEqual(['pc 6000', 'trip 4000']);
  });
});

describe('8. a statement is taken out after something else got a name', () => {
  const start = type(world(plan, chq()), 3, 90000);

  test('what you said since then keeps its name', () => {
    let data = read(start, 1, 1, 100000, [shop(1, -4000)]);
    expect(untracked(data)).toEqual([-6000]);
    data = spend(data, 4, 6000, 2);
    expect(untracked(data)).toEqual([]);
    const without = and(data, ...undoImport([...data.import.values()][0]!, data));
    expect(untracked(without)).toEqual([-4000]);
    expect(week(without, 4)[0]).toBe(10000);
    // Never mind that one: everything is missing again.
    expect(untracked(and(without, ...deleteTransaction(without, typed(without, -6000)[0]!.id)))).toEqual([-10000]);
  });

  test('said before the statement, deleted after it', () => {
    let data = spend(start, 4, 3000, 2);
    data = read(data, 1, 1, 100000, [shop(1, -4000)]);
    expect(untracked(data)).toEqual([-3000]);
    data = and(data, ...deleteTransaction(data, typed(data, -3000)[0]!.id));
    expect(untracked(data)).toEqual([-6000]);
    expect(untracked(and(data, ...undoImport([...data.import.values()][0]!, data)))).toEqual([-10000]);
  });

  test('two statements, taken out in any order', () => {
    const first = read(start, 1, 1, 100000, [shop(1, -4000)]);
    const both = read(first, 2, 2, 96000, [shop(2, -1000, 'Marche Zed')]);
    expect(untracked(both)).toEqual([-5000]);
    const [a, b] = [...both.import.values()].map(({ id }) => id);
    const without = (data: VaultData, id: string) => and(data, ...undoImport(data.import.get(id)!, data));
    expect(untracked(without(both, a!))).toEqual([-9000]);
    expect(untracked(without(both, b!))).toEqual([-6000]);
    expect(untracked(without(without(both, a!), b!))).toEqual([-10000]);
    expect(untracked(without(without(both, b!), a!))).toEqual([-10000]);
  });
});

test('9. money comes back from the account that still has it', () => {
  const buy = (data: VaultData, n: number, cents: number) => and(data, ...buyWithGoal(data, 'pc', { cents, accountId: 'chq', date: day(n), categoryId: 'shopping' }, at(n)));
  const start = world(plan, chq(), tfsa({ balance: 10000 }), tfsa({ id: 'fhsa', balance: 0, order: 6 }), goal({ saved: 10000, accountId: 'tfsa' }));
  let data = buy(start, 1, 4000);
  const early = data;
  data = and(data, ...movedBack(data, 'pc', at(1)));
  data = and(data, ...placeGoal(data, 'pc', 'fhsa', { moved: true }, at(3)));
  data = buy(data, 4, 3000);
  expect(one(data, 4)).toMatchObject({ toMove: 3000, toMoveFrom: 'fhsa' });
  data = and(data, ...movedBack(data, 'pc', at(4)));
  expect([balance(data, 'tfsa', 4), balance(data, 'fhsa', 4), one(data, 4).toMove]).toEqual([0, 3000, 0]);

  // Both still have to come back: one after the other, each from its own.
  let both = and(early, ...placeGoal(early, 'pc', 'fhsa', { moved: true }, at(3)));
  both = buy(both, 4, 3000);
  expect(one(both, 4)).toMatchObject({ toMove: 4000, toMoveFrom: 'tfsa' });
  both = and(both, ...movedBack(both, 'pc', at(4)));
  expect(one(both, 4)).toMatchObject({ toMove: 3000, toMoveFrom: 'fhsa' });
  both = and(both, ...movedBack(both, 'pc', at(4)));
  expect([balance(both, 'tfsa', 4), balance(both, 'fhsa', 4), one(both, 4).toMove, balance(both, 'chq', 4)]).toEqual([0, 3000, 0, 100000]);
});

test('10. a statement with other prices is taken out: both purchases are paid as before', () => {
  let data = world(plan, chq(), goal({ saved: 20000 }));
  for (const n of [1, 8]) data = and(data, ...buyWithGoal(data, 'pc', { cents: 10000, accountId: 'chq', date: day(n), categoryId: 'shopping' }, at(n)));
  const before = data;
  data = read(data, 1, 10, 100000, [shop(1, -9000), shop(8, -11000)]);
  expect(one(data, 11).holds).toBe(0);
  data = and(data, ...undoImport([...data.import.values()][0]!, data));
  expect(one(data, 11).holds).toBe(0);
  expect(all(data).map(({ cents, goal: link }) => [cents, link!.parts[0]!.cents])).toEqual(all(before).map(({ cents, goal: link }) => [cents, link!.parts[0]!.cents]));
});

describe('found by the random lives after that', () => {
  test('a purchase the balance expected goes, after a statement explained the rest', () => {
    const start = type(spend(world(plan, chq()), 2, 2000), 3, 94000);
    const gone = (data: VaultData) => and(data, ...deleteTransaction(data, typed(data, -2000)[0]!.id));
    const less = (data: VaultData) => and(data, ...editTransaction(data, typed(data, -2000)[0]!.id, { cents: -500 }));
    expect([untracked(gone(start)), untracked(less(start))]).toEqual([[-6000], [-5500]]);
    const data = read(start, 1, 1, 100000, [shop(1, -4000)]);
    expect(untracked(data)).toEqual([]);
    const undo = (of: VaultData) => and(of, ...undoImport([...of.import.values()][0]!, of));
    expect([untracked(gone(data)), untracked(less(data))]).toEqual([[-2000], [-1500]]);
    expect([untracked(undo(gone(data))), untracked(undo(less(data)))]).toEqual([[-6000], [-5500]]);
  });

  test('a goal with a price is bought, and wasn’t: what an account you closed had paid doesn’t make it bought', () => {
    const start = world(plan, chq(), account({ id: 'bmo', bank: 'bmo', balance: 30000, balanceDate: day(0), balanceAt: 100, order: 2 }), goal({ saved: 30000 }));
    let data = and(start, ...buyWithGoal(start, 'pc', { cents: 5000, accountId: 'bmo', date: day(1), categoryId: 'fun' }, at(1)));
    data = and(data, ...deleteAccount(data, 'bmo', { today: day(2) }));
    data = and(data, ...saveGoal(data, { name: 'New PC', target: 90000 }, at(3), 'pc'));
    expect(one(data, 3)).toMatchObject({ bought: false, holds: 25000 });
    const bought = and(data, ...buyWithGoal(data, 'pc', { cents: 20000, accountId: 'chq', date: day(3), categoryId: 'fun' }, at(3)));
    expect(one(bought, 3).bought).toBe(true);
    const [tx] = typed(bought, -20000);
    for (const not of [deleteTransaction(bought, tx!.id), unlinkGoal(bought, tx!.id)]) expect(one(and(bought, ...not), 3)).toMatchObject({ bought: false, holds: 25000 });
  });

  test('put in, kept somewhere else, and taken out by mistake: the week still has what went in', () => {
    const start = world(plan, chq(), tfsa(), goal({ weekly: 5000 }));
    let data = and(start, ...moveMoney(start, 'pc', 6000, at(0)));
    data = and(data, ...placeGoal(data, 'pc', 'tfsa', { moved: true }, at(1)));
    const out = and(data, ...moveMoney(data, 'pc', -6000, at(2)));
    expect([one(data, 2).week, one(out, 2).week]).toEqual([0, 5000]);
    expect(one(and(out, ...deleteTransaction(out, typed(out, 6000)[0]!.id)), 2)).toMatchObject({ week: 0, holds: 6000 });
  });
});

/** Small random stories, each with its own books to compare with. */
const random = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;

test('kept in one place after the other, bought from the bank: each account gives back what was its own', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const next = random(seed * 7919);
    const steps: string[] = [];
    let data = world(plan, chq(), tfsa({ balance: 0 }), tfsa({ id: 'fhsa', balance: 0, order: 6 }), goal({ saved: 50000 }));
    const real: Record<string, number> = { chq: 100000, tfsa: 0, fhsa: 0 };
    for (let n = 1; n < 25; n++) {
      const view = one(data, n);
      const { accountId = 'chq' } = view.goal;
      const roll = next();
      if (view.toMove && roll < 0.35) {
        steps.push(`${view.toMove} back from ${view.toMoveFrom}`);
        real.chq! += view.toMove;
        real[view.toMoveFrom!]! -= view.toMove;
        data = and(data, ...movedBack(data, 'pc', at(n)));
      } else if (roll < 0.65) {
        const to = ['chq', 'tfsa', 'fhsa'][Math.floor(next() * 3)]!;
        steps.push(`kept in ${to}`);
        if (to !== accountId) {
          real[accountId]! -= view.holds - (accountId === 'chq' ? 0 : view.here);
          real[to]! += view.holds - (to === 'chq' ? view.here : 0);
          if (accountId !== 'chq' && to !== 'chq') real.chq! -= view.here;
        }
        data = and(data, ...placeGoal(data, 'pc', to === 'chq' ? undefined : to, { moved: true }, at(n)));
      } else if (view.holds > 100) {
        const cents = Math.min(view.holds, 100 + Math.floor(next() * 9000));
        steps.push(`bought ${cents}`);
        real.chq! -= cents;
        data = and(data, ...buyWithGoal(data, 'pc', { cents, accountId: 'chq', date: day(n), categoryId: 'shopping' }, at(n)));
      }
      const is = Object.fromEntries(see(data, n).accounts.map(({ account: { id }, balance: now }) => [id, now]));
      expect(is, `story ${seed}: ${steps.join(', ')}`).toEqual(real);
      expect(Math.min(...Object.values(is)), `story ${seed}: ${steps.join(', ')}`).toBeGreaterThanOrEqual(0);
    }
    for (let i = 0; i < 40 && one(data, 25).toMove; i++) data = and(data, ...movedBack(data, 'pc', at(25)));
    const { goal: { accountId }, holds, here } = one(data, 25);
    const kept = (id: string) => (accountId === id ? holds - here : 0);
    expect([one(data, 25).toMove, balance(data, 'tfsa', 25), balance(data, 'fhsa', 25)], `story ${seed}: ${steps.join(', ')}`).toEqual([0, kept('tfsa'), kept('fhsa')]);
  }
});

test('the bank has other prices: taken out again, the goal paid what it had', () => {
  for (let seed = 1; seed <= 250; seed++) {
    const next = random(seed * 7919);
    let data = world(plan, chq(), goal({ saved: 10000 + Math.floor(next() * 30000) }));
    const prices = [1, 7, 13, 19].map((n) => ({ n, cents: 5000 + Math.floor(next() * 6000) }));
    for (const { n, cents } of prices) data = and(data, ...buyWithGoal(data, 'pc', { cents, accountId: 'chq', date: day(n), categoryId: 'shopping' }, at(n)));
    const paid = (of: VaultData) => all(of).map(({ cents, goal: link }) => [cents, link?.parts[0]?.cents]);
    const was = paid(data);
    const real = prices.map(({ n, cents }) => shop(n, -Math.round(cents * (0.9 + next() * 0.2))));
    const after = read(data, 1, 21, 100000, real);
    expect(one(after, 22).used, `story ${seed}`).toBeLessThanOrEqual(one(after, 22).saved);
    // It pays all of what it paid all of before, as long as it has it.
    const whole = all(after).filter(({ goal: link }, i) => link && was[i]![0] === -was[i]![1]!);
    if (whole.some(({ cents, goal: link }) => link!.parts[0]!.cents < -cents)) expect(one(after, 22).holds, `story ${seed}`).toBe(0);
    expect(paid(and(after, ...undoImport([...after.import.values()][0]!, after))), `story ${seed}`).toEqual(was);
  }
});
