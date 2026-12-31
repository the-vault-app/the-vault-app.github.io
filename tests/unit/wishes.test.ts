import { describe, expect, test } from 'vitest';
import { summarize } from '../../src/core/summary';
import { purchasesLike, shelf, WAIT, wishViews } from '../../src/core/wishes';
import { buyWish, leaveWish, removeWish, saveWish, waitMore, wishToGoal } from '../../src/data/wishes';
import { put, type Transaction, type VaultData, type Wish } from '../../src/data/model';
import { account, and, FRIDAY, repeat, settings, tx, world } from '../fixtures/world';

/** Monday, with $100.00 for the week. */
const TODAY = '2030-11-04';
const NOW = new Date(2030, 10, 4, 12).getTime();
const HOUR = 3_600_000;
const at = { today: TODAY, now: NOW };
const wish = (more: Partial<Wish> = {}) => put('wish', { id: 'w', name: 'Headphones', cents: 8500, decideAt: NOW + 31 * HOUR, createdAt: NOW - 17 * HOUR, ...more });
const plan = (...changes: Parameters<typeof world>) => world(settings(), account(), ...changes);
const views = (data: VaultData, now = NOW) => wishViews(data.wish.values(), summarize(data, TODAY), now);
const the = (data: VaultData) => data.wish.get('w')!;

describe('a wish', () => {
  test('waits 48 hours, and never counts in the week', () => {
    const data = plan();
    const after = and(data, ...saveWish(data, { name: ' Headphones ', cents: 8500 }, at));
    const [view] = views(after);
    expect(view).toMatchObject({ wish: { name: 'Headphones', cents: 8500, decideAt: NOW + WAIT }, ready: false, hours: 48 });
    expect(WAIT).toBe(48 * HOUR);
    expect(summarize(after, TODAY).week).toEqual(summarize(data, TODAY).week);
    expect(views(after, NOW + WAIT)[0]).toMatchObject({ ready: true, hours: 0 });
    expect(views(after, NOW + WAIT - 1)[0]).toMatchObject({ ready: false, hours: 1 });
  });

  test('says what the week would be after it, or that the week can\'t cover it', () => {
    expect(views(plan(wish()))[0]).toMatchObject({ covers: true, after: 1500 });
    expect(views(plan(wish({ cents: 10000 })))[0]).toMatchObject({ covers: true, after: 0 });
    expect(views(plan(wish({ cents: 10001 })))[0]).toMatchObject({ covers: false, after: 0 });
  });

  test('those to decide come first, then the closest to it', () => {
    const three = plan(wish({ id: 'a' }), wish({ id: 'b', decideAt: NOW - HOUR }), wish({ id: 'c', decideAt: NOW + HOUR }), wish({ id: 'd', outcome: 'skipped' }));
    expect(views(three).map((view) => view.wish.id)).toEqual(['b', 'c', 'a']);
  });

  test('another name or price doesn\'t start the wait again, "remind me later" does', () => {
    const data = plan(wish());
    expect(the(and(data, ...saveWish(data, { name: 'Speaker', cents: 9000 }, at, 'w')))).toMatchObject({ name: 'Speaker', cents: 9000, decideAt: the(data).decideAt });
    expect(the(and(data, ...waitMore(data, 'w', NOW))).decideAt).toBe(NOW + WAIT);
    expect(and(data, ...removeWish(data, 'w')).wish.size).toBe(0);
  });
});

describe('not anymore', () => {
  test('goes on the shelf, for this year only', () => {
    const data = plan(wish(), wish({ id: 'old', cents: 5000, outcome: 'skipped', decidedAt: new Date(2029, 11, 31).getTime() }), wish({ id: 'had', cents: 700, outcome: 'bought', decidedAt: NOW }));
    expect(shelf(data.wish.values(), TODAY)).toEqual({ cents: 0, count: 0 });
    const left = and(data, ...leaveWish(data, 'w', NOW));
    expect(shelf(left.wish.values(), TODAY)).toEqual({ cents: 8500, count: 1 });
    expect(shelf(left.wish.values(), '2031-01-01')).toEqual({ cents: 0, count: 0 });
    // It's only a nice number.
    expect(summarize(left, TODAY).money).toEqual(summarize(data, TODAY).money);
  });
});

describe('buy it', () => {
  const what = { cents: 8900, date: TODAY, categoryId: 'fun', accountId: 'chq' };

  test('adds the purchase under its name, and the wish is done', () => {
    const data = plan(wish());
    const after = and(data, ...buyWish(data, 'w', what, at));
    const [bought] = [...after.transaction.values()];
    expect(bought).toMatchObject({ cents: -8900, note: 'Headphones', categoryId: 'fun', source: 'quick' });
    expect(the(after)).toMatchObject({ outcome: 'bought', txId: bought!.id, decidedAt: NOW });
    expect(views(after)).toEqual([]);
    expect(summarize(after, TODAY).week.spent).toBe(8900);
    expect(and(data, ...buyWish(data, 'w', { ...what, note: 'Red ones' }, at)).transaction.values().next().value).toMatchObject({ note: 'Red ones' });
  });

  test('in cash without a wallet too', () => {
    const data = plan(wish());
    expect([...and(data, ...buyWish(data, 'w', { ...what, accountId: undefined }, at)).transaction.values()]).toHaveLength(1);
  });

  test('the bank already has it: nothing is added', () => {
    const data = plan(wish(), tx(TODAY, -8755, { id: 'line', source: 'download' }));
    const after = and(data, ...buyWish(data, 'w', { txId: 'line' }, at));
    expect(after.transaction).toEqual(data.transaction);
    expect(the(after)).toMatchObject({ outcome: 'bought', txId: 'line' });
    expect(buyWish(data, 'w', { txId: 'gone' }, at)).toEqual([]);
    expect(buyWish(data, 'nope', what, at)).toEqual([]);
  });

  test('which purchases could be it: about that price, since you wished for it', () => {
    const line = (id: string, cents: number, more: Partial<Transaction> = {}, date = '2030-11-03') => tx(date, cents, { id, source: 'download', ...more });
    const bill = repeat({ id: 'gym', cents: 8500, anchor: '2030-11-03', merchant: 'gym zed' });
    const data = plan(
      // With the sales tax it's 15% more than the price on the shelf.
      wish(), line('tax', -9773), line('exact', -8500), line('cheap', -7000), line('dear', -10300), line('before', -8500, {}, '2030-10-30'),
      line('income', 8500), line('bill', -8500, { merchant: 'gym zed' }), bill, line('other', -8600), wish({ id: 'x', outcome: 'bought', txId: 'other' }),
    );
    expect(purchasesLike(summarize(data, TODAY), the(data), data.wish.values()).map(({ id }) => id)).toEqual(['exact', 'tax']);
  });
});

test('every purchase near the price can be picked: the right one may be the fourth', () => {
  const bought = [-8410, -8500, -8600, -9800].map((cents, i) => tx(TODAY, cents, { id: `t${i}`, source: 'statement', merchant: `shop ${i}` }));
  const data = plan(wish(), ...bought);
  expect(purchasesLike(summarize(data, TODAY), the(data), data.wish.values()).map(({ id }) => id)).toEqual(['t1', 't0', 't2', 't3']);
});

test('make it a goal: the goal is there, and the wish is done', () => {
  const data = plan(wish());
  const after = and(data, ...wishToGoal(data, 'w', { name: 'Headphones', target: 8500, weekly: 1000 }, at));
  expect([...after.goal.values()]).toMatchObject([{ name: 'Headphones', target: 8500, weekly: 1000 }]);
  expect(the(after)).toMatchObject({ outcome: 'goal', decidedAt: NOW });
  expect(shelf(after.wish.values(), TODAY).count).toBe(0);
  expect(FRIDAY).toBe('2030-11-01');
});
