import { describe, expect, test } from 'vitest';
import { addDays, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { quickAdd } from '../../src/data/actions';
import { buyWithGoal, linkMove, moveMoney, movedBack, putAway, unlinkGoal } from '../../src/data/goals';
import { type Change, type Goal, put, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, settings, world } from '../fixtures/world';

/** Money you moved or spent for a goal, when the bank's own line for it comes in. */
const day = (n: number): ISODate => addDays(FRIDAY, n);
let clock = 5000;
const at = (n: number) => ({ today: day(n), now: ++clock });
const goal = (more: Partial<Goal> = {}): Change => put('goal', { id: 'pc', name: 'New PC', saved: 0, createdAt: 1, ...more });
const line = (n: number, cents: number, type: string, text = ''): ParsedLine => ({ date: day(n), type, text, cents });
const moved = (n: number, cents: number) => line(n, cents, 'Virement INTERAC');
const invest = (n: number, cents: number) => line(n, cents, 'Investissement', 'Wealthsimple');
const shop = (n: number, cents: number) => line(n, cents, 'Achat point de vente', 'Xpos Boutique Zed 204 Magog QCCA');
const statement = (lines: ParsedLine[], more: Partial<ParsedStatement> = {}): ParsedStatement => ({
  bank: 'scotia', type: 'chequing', from: FRIDAY, to: day(29), opening: 120000, closing: 120000 + lines.reduce((all, { cents }) => all + cents, 0), offBy: 0, lines, ...more,
});
const read = (data: VaultData, lines: ParsedLine[], more: Partial<ParsedStatement> = {}) => {
  const review = reviewStatement(statement(lines, more), data, { hash: `h${++clock}`, at: ++clock });
  return { review, data: and(data, ...saveReview(review)) };
};
const start = world(
  settings(),
  account({ balanceDate: day(-1) }),
  account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 50000, order: 5 }),
  goal({ accountId: 'tfsa', weekly: 2000, target: 60000 }),
  goal({ id: 'trip', name: 'Trip', accountId: 'tfsa', weekly: 2500, createdAt: 2 }),
);
const see = (data: VaultData, n: number) => summarize(data, day(n));
const holds = (data: VaultData, n = 30) => see(data, n).goals.map((view) => view.holds);
const balances = (data: VaultData, n = 30) => see(data, n).accounts.map(({ balance }) => balance);
const moves = (data: VaultData) => [...data.transaction.values()].filter((tx) => tx.goal?.with);

describe('money you moved for your goals', () => {
  test('the bank’s line takes its place, whatever day of that week you said it', () => {
    for (const [said, posted] of [[0, 0], [2, 0], [6, 0], [6, 4], [2, 5], [0, 5]] as const) {
      const data = and(start, ...putAway(start, at(said)));
      const { review, data: after } = read(data, [invest(posted, -4500)]);
      expect(review, `said on day ${said}, posted on day ${posted}`).toMatchObject({ matched: 1, added: 0 });
      expect(moves(after)).toMatchObject([{ date: day(posted), source: 'statement', kind: 'transfer', goal: { with: 'tfsa', parts: [{ cents: 2000 }, { cents: 2500 }] } }]);
      expect(holds(after)).toEqual([2000, 2500]);
      expect(balances(after)).toEqual([115500, 54500]);
      // Taking the statement back out leaves what you said.
      const back = and(after, ...undoImport([...after.import.values()][0]!, after));
      expect([...back.transaction.values()]).toEqual([...data.transaction.values()]);
    }
  });

  test('every week has its own line', () => {
    let data = start;
    for (const n of [6, 7, 17, 21]) data = and(data, ...putAway(data, at(n)));
    const { review, data: after } = read(data, [invest(0, -4500), invest(8, -4500), invest(14, -4500), invest(23, -4500)]);
    expect(review).toMatchObject({ matched: 4, added: 0 });
    expect(holds(after)).toEqual([8000, 10000]);
    // The week before is another one.
    const early = and(start, ...putAway(start, at(9)));
    expect(read(early, [invest(5, -4500)]).review).toMatchObject({ matched: 0, added: 1 });
  });

  test('a purchase of the same price is still a purchase', () => {
    const data = and(start, ...putAway(start, at(2)));
    const { review, data: after } = read(data, [shop(3, -4500)]);
    expect(review).toMatchObject({ matched: 0, added: 1 });
    expect(moves(after)).toHaveLength(1);
  });

  test('sent from your other bank', () => {
    const two = and(start, account({ id: 'bmo', bank: 'bmo', balance: 90000, balanceDate: day(-1), order: 2 }));
    const data = and(two, ...putAway(two, at(3)));
    const { review, data: after } = read(data, [moved(0, -4500)], { bank: 'bmo', opening: 90000, closing: 85500 });
    expect(review).toMatchObject({ matched: 1, added: 0 });
    expect(balances(after)).toEqual([120000, 85500, 54500]);
    expect(holds(after)).toEqual([2000, 2500]);
  });

  test('money that came back is not income', () => {
    let data = and(start, ...putAway(start, at(0)));
    data = and(data, ...moveMoney(data, 'trip', -1500, at(6)));
    for (const back of [moved(2, 1500), invest(2, 1500), line(2, 1500, 'Dépôt')]) {
      const { review, data: after } = read(data, [invest(0, -4500), back]);
      expect(review).toMatchObject({ matched: 2, added: 0 });
      expect(moves(after).map(({ kind }) => kind)).toEqual(['transfer', 'transfer']);
      expect(holds(after)).toEqual([2000, 1000]);
      expect(balances(after)).toEqual([117000, 53000]);
    }
  });

  test('a goal kept in a savings account: both banks show it, and it counts once', () => {
    const savings = account({ id: 'save', type: 'savings', spendable: false, balance: 10000, balanceDate: day(-1), order: 3 });
    const open = world(settings(), account({ balanceDate: day(-1) }), savings, goal({ accountId: 'save', weekly: 2000 }));
    const data = and(open, ...putAway(open, at(6)));
    const { data: one } = read(data, [line(0, 2000, 'Virement', 'Tf 1234#5678')], { type: 'savings', opening: 10000, closing: 12000 });
    const { data: both } = read(one, [line(0, -2000, 'Virement', 'Tf 1234#5678')]);
    for (const world of [data, one, both]) {
      expect(balances(world)).toEqual([118000, 12000]);
      expect(holds(world)).toEqual([2000]);
      expect(see(world, 6).week.spent).toBe(0);
    }
  });

  test('a line you linked goes away with its statement: that week is asked again', () => {
    const { data } = read(start, [invest(1, -4500)], { to: day(2) });
    const { found } = see(data, 3);
    const linked = and(data, ...linkMove(data, found!.tx.id, at(3)));
    expect(see(linked, 3).goals.map(({ week, put, holds }) => [week, put, holds])).toEqual([[0, 2000, 2000], [0, 2500, 2500]]);
    const back = and(linked, ...undoImport([...linked.import.values()][0]!, linked));
    expect(see(back, 3).goals.map(({ week, put, holds }) => [week, put, holds])).toEqual([[2000, 0, 0], [2500, 0, 0]]);
  });
});

describe('what a goal paid for', () => {
  const ready = world(settings(), account({ balanceDate: day(-1) }), goal({ saved: 60000, target: 60000 }));
  const bought = and(ready, ...buyWithGoal(ready, 'pc', { cents: 55000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, at(1)));

  test('stays linked when the bank’s line takes its place, at the bank’s price', () => {
    for (const [price, left, week] of [[55000, 5000, 0], [56234, 3766, 0], [62000, 0, 2000], [54000, 6000, 0]] as const) {
      const { review, data } = read(bought, [shop(3, -price)], { to: day(4) });
      expect(review).toMatchObject({ matched: 1, added: 0 });
      expect(see(data, 5).goals[0]).toMatchObject({ holds: left, bought: true });
      expect(see(data, 5).week.spent).toBe(week);
      const back = and(data, ...undoImport([...data.import.values()][0]!, data));
      expect([...back.transaction.values()]).toEqual([...bought.transaction.values()]);
    }
  });

  test('linked, or not anymore, after the bank’s line took its place: that stays when the statement goes', () => {
    const typed = and(ready, ...quickAdd(ready, { cents: 55000, accountId: 'chq', date: day(1), categoryId: 'shopping' }, ++clock));
    const { data } = read(typed, [shop(1, -56234)], { to: day(4) });
    const id = [...data.transaction.keys()][0]!;
    const linked = and(data, ...buyWithGoal(data, 'pc', { txId: id }, at(5)));
    expect(see(linked, 5).goals[0]).toMatchObject({ holds: 3766, bought: true });
    const back = and(linked, ...undoImport([...linked.import.values()][0]!, linked));
    // The typed price again, and the goal still pays all of it.
    expect(see(back, 5).goals[0]).toMatchObject({ holds: 5000, bought: true });
    expect(see(back, 5).week.spent).toBe(0);

    const { data: other } = read(bought, [shop(1, -55000)], { to: day(4) });
    const not = and(other, ...unlinkGoal(other, [...other.transaction.keys()][0]!));
    const gone = and(not, ...undoImport([...not.import.values()][0]!, not));
    expect(see(gone, 5).goals[0]).toMatchObject({ holds: 60000, bought: false });
    expect(see(gone, 5).week.spent).toBe(55000);
  });

  test('two purchases that both cost more never take the same money twice', () => {
    const open = world(settings(), account({ balanceDate: day(-1) }), goal({ saved: 21000 }));
    let data = and(open, ...buyWithGoal(open, 'pc', { cents: 10000, accountId: 'chq', date: day(1) }, at(1)));
    data = and(data, ...buyWithGoal(data, 'pc', { cents: 10000, accountId: 'chq', date: day(2) }, at(2)));
    const { data: after } = read(data, [shop(1, -10900), shop(2, -10900)], { to: day(4) });
    expect(see(after, 5).goals[0]).toMatchObject({ holds: 0, used: 21000 });
    expect(see(after, 5).week.spent).toBe(800);
  });

  test('bought from your bank while the goal is in the TFSA, then moved back', () => {
    const away = world(settings(), account({ balanceDate: day(-1) }), account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple', balance: 70000, order: 5 }), goal({ saved: 60000, accountId: 'tfsa' }));
    let data = and(away, ...buyWithGoal(away, 'pc', { cents: 60000, accountId: 'chq', date: day(1) }, at(1)));
    data = and(data, ...movedBack(data, 'pc', at(3)));
    const { review, data: after } = read(data, [shop(1, -60000), moved(2, 60000)], { to: day(4) });
    expect(review).toMatchObject({ matched: 2, added: 0 });
    expect(see(after, 5).goals[0]).toMatchObject({ holds: 0, toMove: 0 });
    expect(balances(after, 5)).toEqual([120000, 10000]);
    expect(see(after, 5).week.spent).toBe(0);
  });
});
