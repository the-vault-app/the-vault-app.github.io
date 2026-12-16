import { describe, expect, test } from 'vitest';
import { addDays } from '../../src/core/dates';
import { knownSpans, moneyLasts, weeklyPace } from '../../src/core/pace';
import type { BalanceSnapshot, ImportBatch, Transaction } from '../../src/data/model';

const TODAY = '2030-12-01';
let n = 0;
const tx = (date: string, cents: number, accountId = 'chq'): Transaction => ({
  id: `t${++n}`, accountId, date, cents, kind: 'expense', name: 'x', merchant: 'x', categoryId: 'other', categoryBy: 'auto', source: 'statement', createdAt: 1,
});
const batch = (from: string, to: string, accountId = 'chq') => ({ id: `b${++n}`, accountId, from, to }) as ImportBatch;
const typed = (date: string, from: 'you' | 'statement' = 'you', accountId = 'chq'): BalanceSnapshot => ({ id: `${accountId}:${date}`, accountId, date, cents: 0, from });

describe('which days are known', () => {
  test('statements cover their own period, touching ones join up', () => {
    expect(knownSpans('chq', [batch('2030-10-01', '2030-10-31'), batch('2030-11-01', '2030-11-30'), batch('2030-08-01', '2030-08-31'), batch('2030-11-05', '2030-11-20', 'else')], [])).toEqual([
      { from: '2030-08-01', to: '2030-08-31' },
      { from: '2030-10-01', to: '2030-11-30' },
    ]);
  });

  test('two balances in a row make the days between them known', () => {
    expect(knownSpans('chq', [], [typed('2030-11-01'), typed('2030-11-08'), typed('2030-11-15')])).toEqual([{ from: '2030-11-02', to: '2030-11-15' }]);
    expect(knownSpans('chq', [], [typed('2030-11-01')])).toEqual([]);
  });

  test('a hole between a typed balance and a later statement stays unknown', () => {
    const snapshots = [typed('2030-10-05'), typed('2030-10-31', 'statement'), typed('2030-11-30', 'statement')];
    expect(knownSpans('chq', [batch('2030-11-01', '2030-11-30')], snapshots)).toEqual([{ from: '2030-11-01', to: '2030-11-30' }]);
  });
});

describe('spending pace', () => {
  const spans = new Map([['chq', [{ from: '2030-11-01', to: '2030-11-28' }]]]);

  test('average week over the known days', () => {
    const txs = [0, 7, 14, 21].map((d) => tx(addDays('2030-11-03', d), -7000));
    const pace = weeklyPace({ txs, spans, today: TODAY, counts: () => true })!;
    expect(pace.weekly).toBeGreaterThan(6700);
    expect(pace.weekly).toBeLessThan(7300);
    expect(pace.days).toBe(28);
  });

  test('recent weeks weigh more', () => {
    const long = new Map([['chq', [{ from: '2030-09-06', to: '2030-11-28' }]]]);
    const rising = weeklyPace({ txs: [tx('2030-09-10', -10000), tx('2030-11-26', -50000)], spans: long, today: TODAY, counts: () => true })!;
    const falling = weeklyPace({ txs: [tx('2030-09-10', -50000), tx('2030-11-26', -10000)], spans: long, today: TODAY, counts: () => true })!;
    expect(rising.weekly).toBeGreaterThan(falling.weekly * 2);
  });

  test('spending outside the known days, and what does not count, is left out', () => {
    const txs = [tx('2030-11-10', -7000), tx('2030-11-30', -90000), { ...tx('2030-11-12', -90000), merchant: 'bill' }];
    expect(weeklyPace({ txs, spans, today: TODAY, counts: (t) => t.merchant !== 'bill' })!.weekly).toBeLessThan(2100);
  });

  test('each account is averaged over its own known days', () => {
    const both = new Map([...spans, ['card', [{ from: '2030-10-15', to: '2030-11-11' }]] as const]);
    const txs = [tx('2030-11-14', -28000), tx('2030-10-28', -28000, 'card')];
    const pace = weeklyPace({ txs, spans: both, today: TODAY, counts: () => true })!;
    expect(pace.weekly).toBeGreaterThan(13000);
    expect(pace.weekly).toBeLessThan(15000);
  });

  test('too little history gives no answer instead of a guess', () => {
    expect(weeklyPace({ txs: [], spans: new Map([['chq', [{ from: '2030-11-20', to: '2030-11-28' }]]]), today: TODAY, counts: () => true })).toBeNull();
    expect(weeklyPace({ txs: [], spans: new Map(), today: TODAY, counts: () => true })).toBeNull();
  });

  test('more money back than spent counts as zero, never below', () => {
    expect(weeklyPace({ txs: [tx('2030-11-14', 5000)], spans, today: TODAY, counts: () => true })!.weekly).toBe(0);
  });
});

describe('how long the money lasts', () => {
  test('pace and bills eat the money day by day', () => {
    expect(moneyLasts({ today: TODAY, available: 70000, weekly: 7000, bills: [], pay: [] })).toEqual({ weeks: 10, until: '2031-02-09', steady: false });
    expect(moneyLasts({ today: TODAY, available: 70000, weekly: 7000, bills: [{ date: '2030-12-20', cents: 35000 }], pay: [] })).toMatchObject({ weeks: 5 });
  });

  test('a bill that lands before later pay ends it', () => {
    expect(moneyLasts({ today: TODAY, available: 10000, weekly: 0, bills: [{ date: '2030-12-10', cents: 15000 }], pay: [{ date: '2030-12-12', cents: 90000 }] })).toMatchObject({ weeks: 1, until: '2030-12-09' });
  });

  test('two years or more is steady', () => {
    const pay = Array.from({ length: 110 }, (_, i) => ({ date: addDays(TODAY, i * 7), cents: 10000 }));
    expect(moneyLasts({ today: TODAY, available: 10000, weekly: 8000, bills: [], pay })).toMatchObject({ steady: true, weeks: 104 });
  });

  test('nothing left means zero weeks', () => {
    expect(moneyLasts({ today: TODAY, available: -500, weekly: 7000, bills: [], pay: [] })).toMatchObject({ weeks: 0, until: TODAY });
  });
});
