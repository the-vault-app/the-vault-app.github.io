import { describe, expect, test } from 'vitest';
import { noSpendOf, START_WITH } from '../../src/core/nospend';
import { addDays, type ISODate } from '../../src/core/dates';
import { summarize } from '../../src/core/summary';
import { quietDay, setNoSpend } from '../../src/data/habits';
import { put, type Transaction, type VaultData } from '../../src/data/model';
import { account, and, batch, repeat, settings, tx, world } from '../fixtures/world';

/** Wednesday of the week that starts on Friday the 1st. */
const TODAY = '2030-11-06';
const on = settings({ noSpend: { categories: START_WITH } });
const seen = (data: VaultData, today: ISODate = TODAY) => noSpendOf(data, summarize(data, today))!;
const week = (data: VaultData, today?: ISODate) => seen(data, today).week.map(({ state }) => ({ quiet: 'o', spent: 'x', open: '?', ahead: '.' })[state]).join('');
const buy = (date: ISODate, more: Partial<Transaction> = {}) => tx(date, -2000, { source: 'statement', categoryId: 'eating', merchant: 'resto', ...more });
const file = batch('2030-10-01', '2030-11-04');
const plan = (...changes: Parameters<typeof world>) => world(on, account(), buy('2030-10-05'), ...changes);

describe('days without spending', () => {
  test('off until you turn it on', () => {
    const data = world(settings(), account());
    expect(noSpendOf(data, summarize(data, TODAY))).toBeNull();
    const after = and(data, ...setNoSpend(data, START_WITH, TODAY));
    expect(week(after)).toBe('??????.');
    const off = and(after, ...setNoSpend(after, null, TODAY));
    expect(noSpendOf(off, summarize(off, TODAY))).toBeNull();
    expect(START_WITH).toEqual(['eating', 'fun', 'shopping', 'alcohol']);
  });

  test('only days the bank\'s lines cover count. Today isn\'t over', () => {
    expect(week(plan(file))).toBe('oooo??.');
    expect(week(plan(file, buy('2030-11-02')))).toBe('oxoo??.');
    // One you typed shows at once.
    expect(week(plan(file, buy(TODAY, { source: 'quick' })))).toBe('oooo?x.');
  });

  test('the last day of a download may not be over', () => {
    const download = put('import', { ...[...world(file).import.values()][0]!, download: true });
    expect(week(plan(download))).toBe('ooo???.');
  });

  test('every account you buy with has to be known', () => {
    const card = account({ id: 'card', type: 'card', balance: -5000, order: 1 });
    expect(week(plan(file, card))).toBe('oooo??.');
    const used = buy('2030-10-12', { accountId: 'card' });
    expect(week(plan(file, card, used))).toBe('??????.');
    expect(week(plan(file, card, used, batch('2030-10-10', '2030-11-02', 'card')))).toBe('oo????.');
    // Not used for two months: it doesn't hold the others back.
    expect(week(plan(file, card, buy('2030-08-12', { accountId: 'card' })))).toBe('oooo??.');
  });

  test('waiting doesn\'t make a day known: an account counts until 60 days after its last purchase', () => {
    const card = account({ id: 'card', type: 'card', balance: -5000, order: 1 });
    // 60 days after September 3 is November 2.
    const data = plan(file, card, buy('2030-09-03', { accountId: 'card' }));
    expect(week(data)).toBe('??oo??.');
    expect(week(data, '2030-11-07')).toBe('??oo???');
  });

  test('bills, groceries and other categories never break one', () => {
    const gym = repeat({ merchant: 'gym', categoryId: 'fun', cents: 2000, anchor: '2030-11-02', cadence: 'monthly' });
    expect(week(plan(file, gym, buy('2030-11-02', { merchant: 'gym', categoryId: 'fun' }), buy('2030-11-03', { categoryId: 'groceries' })))).toBe('oooo??.');
  });

  test('a purchase that was cancelled the same day doesn\'t either', () => {
    expect(week(plan(file, buy('2030-11-02'), tx('2030-11-02', 2000, { kind: 'expense', source: 'statement', categoryId: 'eating', merchant: 'resto' })))).toBe('oooo??.');
  });

  test('you can say it yourself for a day that is over, and a late purchase still changes it', () => {
    const data = plan();
    const said = and(data, ...quietDay(data, '2030-11-05', TODAY));
    expect(week(said)).toBe('????o?.');
    expect(week(and(said, buy('2030-11-05')))).toBe('????x?.');
    expect(quietDay(data, TODAY, TODAY)).toEqual([]);
    expect(quietDay(world(settings()), '2030-11-05', TODAY)).toEqual([]);
  });
});

describe('days you can answer', () => {
  test('the last seven, also those of the week before', () => {
    const cash = world(on, account({ id: 'cash', type: 'cash' }));
    // Friday: Thursday belongs to the week that just ended.
    expect(seen(cash, '2030-11-08').unknown).toEqual([1, 2, 3, 4, 5, 6, 7].map((day) => `2030-11-0${day}`));
    const said = [1, 2, 3, 4, 5, 6, 7].reduce((data, day) => and(data, ...quietDay(data, `2030-11-0${day}`, '2030-11-08')), cash);
    expect(seen(said, '2030-11-08')).toMatchObject({ unknown: [], run: 7 });
    expect(seen(plan(file)).unknown).toEqual(['2030-11-05']);
  });
});

describe('how many in a row', () => {
  test('so far, and the best one', () => {
    const data = plan(file, buy('2030-10-20'), buy('2030-11-01'));
    // Oct 6 to 19 is 14 days, Oct 21 to 31 is 11, and Nov 2 to 4 is 3.
    expect(seen(data)).toMatchObject({ run: 3, best: 14, since: '2030-11-02', beats: null });
  });

  test('a purchase after the last known day ends it', () => {
    expect(seen(plan(file, buy('2030-11-05', { source: 'quick' })))).toMatchObject({ run: 0, best: 30 });
  });

  test('a day in the middle that nobody knows can\'t be in a row', () => {
    const gap = plan(batch('2030-10-01', '2030-10-20'), batch('2030-10-22', '2030-11-04'));
    expect(seen(gap)).toMatchObject({ run: 14, best: 15 });
    expect(seen(and(gap, ...quietDay(gap, '2030-10-21', TODAY)))).toMatchObject({ run: 30, best: 30 });
  });

  test('a new best is worth saying from three days on, when there was one before', () => {
    const spent = [...Array(9).keys()].map((i) => buy(addDays('2030-10-01', i * 3)));
    const data = plan(file, ...spent, buy('2030-10-28'));
    expect(seen(data)).toMatchObject({ run: 7, best: 7, beats: 2 });
    expect(seen(plan(file, buy('2030-10-31'), buy('2030-11-02')))).toMatchObject({ run: 2, beats: null });
    // The very first one has nothing to beat.
    expect(seen(world(on, account(), file, buy('2030-10-01')))).toMatchObject({ run: 34, beats: null });
  });

  test('a new best waits for days the bank can\'t add to anymore', () => {
    const [read] = [...world(file).import.values()];
    const spent = [...Array(9).keys()].map((i) => buy(addDays('2030-10-01', i * 3)));
    // Taken on Nov 4: what you bought since Oct 31 may still show up.
    const data = plan(put('import', { ...read!, download: true }), ...spent, buy('2030-10-28'));
    expect(seen(data)).toMatchObject({ run: 6, beats: null });
    expect(seen(and(data, ...quietDay(data, '2030-11-01', TODAY)))).toMatchObject({ run: 6, beats: 2 });
  });
});
