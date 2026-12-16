import { describe, expect, test } from 'vitest';
import { addDays, addMonths } from '../../src/core/dates';
import { findRepeats, linkRepeats } from '../../src/core/repeats';
import type { Recurring, Transaction } from '../../src/data/model';

let n = 0;
const tx = (date: string, cents: number, merchant = 'assurance zed', more: Partial<Transaction> = {}): Transaction => ({
  id: `t${++n}`, accountId: 'chq', date, cents: -cents, kind: 'expense', name: merchant, merchant, categoryId: 'car', categoryBy: 'auto', source: 'statement', createdAt: 1, ...more,
});
const series = (dates: string[], cents: number | number[], merchant?: string, more?: Partial<Transaction>) =>
  dates.map((date, i) => tx(date, Array.isArray(cents) ? cents[i]! : cents, merchant, more));
const every = (start: string, days: number, count: number) => Array.from({ length: count }, (_, i) => addDays(start, i * days));
const months = (start: string, step: number, count: number, day?: number) => Array.from({ length: count }, (_, i) => addMonths(start, i * step, day));
const repeat = (more: Partial<Recurring> = {}): Recurring => ({
  id: 'r1', status: 'confirmed', name: 'Assurance', merchant: 'assurance zed', categoryId: 'car', cadence: 'monthly', anchor: '2030-03-15', cents: 12000, min: 12000, max: 12000, from: 'found', createdAt: 1, ...more,
});
const only = (txs: Transaction[], known: Recurring[] = []) => {
  const found = findRepeats(txs, known);
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe('finds every rhythm', () => {
  test.each([
    ['weekly', every('2030-01-04', 7, 5)],
    ['biweekly', every('2030-01-04', 14, 4)],
    ['fourweekly', every('2030-01-04', 28, 5)],
    ['monthly', months('2030-01-15', 1, 4)],
    ['bimonthly', months('2030-01-15', 2, 4)],
    ['quarterly', months('2030-01-15', 3, 3)],
    ['semiannual', months('2029-01-15', 6, 3)],
    ['yearly', months('2027-01-15', 12, 3)],
  ] as const)('%s', (cadence, dates) => {
    expect(only(series([...dates], 4999))).toMatchObject({ cadence, cents: 4999, seen: dates.length, why: 'pattern' });
  });

  test('two identical bills two weeks apart are enough', () => {
    expect(only(series(['2030-11-09', '2030-11-23'], 15000, 'pret zed', { categoryId: 'debt' }))).toMatchObject({ cadence: 'biweekly', anchor: '2030-11-23' });
  });

  test('two identical bills a month apart are monthly, even 28 days apart', () => {
    expect(only(series(['2030-02-05', '2030-03-05'], 5000))).toMatchObject({ cadence: 'monthly', day: 5 });
    expect(only(series(['2030-11-01', '2030-11-29'], 5000)).cadence).toBe('monthly');
  });

  test('weekends and holidays may move a date by a few days', () => {
    expect(only(series(['2030-01-15', '2030-02-15', '2030-03-18', '2030-04-15'], 5000))).toMatchObject({ cadence: 'monthly', day: 15 });
    expect(only(series(['2030-01-04', '2030-01-18', '2030-02-01', '2030-02-16'], 5000)).cadence).toBe('biweekly');
  });

  test('a bill at the end of the month stays at the end of the month', () => {
    expect(only(series(['2030-11-30', '2030-12-31', '2031-01-31', '2031-02-28'], 5000))).toMatchObject({ cadence: 'monthly', day: 31 });
  });

  test('a missing month does not hide it', () => {
    expect(only(series(['2030-01-15', '2030-02-15', '2030-04-15', '2030-05-15'], 5000)).cadence).toBe('monthly');
  });

  test('amounts that vary a little are one bill, planned on the safe side', () => {
    expect(only(series(months('2030-01-15', 1, 4), [10000, 10800, 9600, 10500]))).toMatchObject({ cadence: 'monthly', cents: 10800, min: 9600, max: 10800 });
  });

  test('after a price change the new price is used', () => {
    expect(only(series(months('2030-01-15', 1, 4), [1599, 1599, 1599, 1699])).cents).toBe(1699);
  });

  test('two plans at the same company are two repeats', () => {
    const found = findRepeats([...series(months('2030-01-05', 1, 4), 4500), ...series(months('2030-01-20', 1, 4), 12000)], []);
    expect(found.map((f) => [f.cents, f.day]).sort()).toEqual([[12000, 20], [4500, 5]]);
  });
});

describe('does not cry wolf', () => {
  test('ordinary shopping is ignored', () => {
    const visits = series(['2030-11-01', '2030-11-04', '2030-11-08', '2030-11-13', '2030-11-18', '2030-11-25', '2030-11-29'], [3140, 9875, 2760, 4415, 1925, 2760, 5230], 'amazon', { categoryId: 'shopping' });
    expect(findRepeats(visits, [])).toEqual([]);
  });

  test('two equal purchases at an everyday shop prove nothing, three regular ones do', () => {
    const coffee = (count: number) => series(every('2030-11-05', 7, count), 425, 'cafe zed', { categoryId: 'eating' });
    expect(findRepeats(coffee(2), [])).toEqual([]);
    expect(only(coffee(4)).cadence).toBe('weekly');
  });

  test('weekly groceries are shopping, even when some amounts look alike', () => {
    const weeks = every('2030-09-06', 7, 11);
    const amounts = [7211, 9480, 7655, 6120, 7804, 9902, 8223, 5840, 8020, 9310, 8733];
    expect(findRepeats(series(weeks, amounts, 'epicerie zed', { categoryId: 'groceries' }), [])).toEqual([]);
  });

  test('a fixed price among other purchases at the same shop is still found', () => {
    const pass = series(months('2030-08-01', 1, 4), 9700, 'transport zed', { categoryId: 'transport' });
    const rides = series(['2030-08-09', '2030-09-20', '2030-10-03', '2030-10-28'], [375, 1150, 375, 775], 'transport zed', { categoryId: 'transport' });
    expect(only([...pass, ...rides])).toMatchObject({ cadence: 'monthly', cents: 9700 });
  });

  test('a purchase that was cancelled does not count', () => {
    const back = tx('2030-12-11', -5000);
    expect(findRepeats([...series(['2030-11-10', '2030-12-10'], 5000), back], [])).toEqual([]);
  });

  test('something that stopped long ago is not suggested', () => {
    expect(findRepeats([...series(months('2029-01-15', 1, 4), 5000), tx('2030-11-01', 900, 'autre')], [])).toEqual([]);
  });

  test('money in, transfers and interest are never suggested as bills', () => {
    expect(findRepeats(series(months('2030-01-15', 1, 4), 5000, 'interest'), [])).toEqual([]);
    expect(findRepeats(series(months('2030-01-15', 1, 4), 5000, 'transfer-out', { kind: 'transfer' }), [])).toEqual([]);
  });

  test('confirmed and dismissed ones are not suggested again', () => {
    const bills = series(months('2030-01-15', 1, 4), 12000);
    expect(findRepeats(bills, [repeat()])).toEqual([]);
    expect(findRepeats(bills, [repeat({ status: 'dismissed' })])).toEqual([]);
    expect(findRepeats([...bills, ...series(months('2030-01-03', 1, 4), 4000)], [repeat({ status: 'dismissed' })])).toHaveLength(1);
  });
});

test('a known subscription is suggested from a single charge, and says so', () => {
  expect(only([tx('2030-11-12', 1264, 'spotify', { categoryId: 'subs' })])).toMatchObject({ cadence: 'monthly', day: 12, why: 'subscription', seen: 1 });
});

describe('links payments to their bill', () => {
  test('each due date takes the closest payment, once', () => {
    const paid = series(['2030-02-15', '2030-03-17'], 12000);
    const other = tx('2030-03-16', 3000);
    const links = linkRepeats([...paid, other], [repeat()]);
    expect(links.get(paid[0]!.id)).toBe('r1');
    expect(links.get(paid[1]!.id)).toBe('r1');
    expect(links.has(other.id)).toBe(false);
  });

  test('a bill added by hand finds its payment by amount and date', () => {
    const payment = tx('2030-03-16', 12000, 'compagnie x');
    expect(linkRepeats([payment], [repeat({ merchant: undefined, from: 'you' })]).get(payment.id)).toBe('r1');
    expect(linkRepeats([tx('2030-03-25', 12000, 'compagnie x')], [repeat({ merchant: undefined, from: 'you' })]).size).toBe(0);
  });

  test('the card payment is recognised whatever its amount', () => {
    const payment = tx('2030-03-12', 9000, 'card-payment', { kind: 'transfer' });
    expect(linkRepeats([payment], [repeat({ merchant: 'card-payment', debtId: 'card', cents: 7000, min: 7000, max: 7000 })]).get(payment.id)).toBe('r1');
  });

  test('what you linked by hand stays linked', () => {
    const payment = tx('2030-06-01', 77700, 'compagnie x', { recurringId: 'r1' });
    expect(linkRepeats([payment], [repeat()]).get(payment.id)).toBe('r1');
  });
});
