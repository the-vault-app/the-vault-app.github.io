import { expect, test } from 'vitest';
import { nextOccurrence, occurrences, perWeek, yearlyTotal } from '../../src/core/schedule';

test('every 2 weeks keeps its rhythm across New Year', () => {
  expect(occurrences({ cadence: 'biweekly', anchor: '2030-12-09' }, '2030-12-01', '2031-01-31')).toEqual([
    '2030-12-09',
    '2030-12-23',
    '2031-01-06',
    '2031-01-20',
  ]);
});

test('the anchor can be in the future or the past', () => {
  const rule = { cadence: 'weekly', anchor: '2030-11-15' } as const;
  expect(occurrences(rule, '2030-10-30', '2030-11-10')).toEqual(['2030-11-01', '2030-11-08']);
  expect(occurrences(rule, '2030-12-01', '2030-12-07')).toEqual(['2030-12-06']);
});

test('a bill on the last day of the month never slips to the first', () => {
  const rule = { cadence: 'monthly', anchor: '2030-11-30', day: 31 } as const;
  expect(occurrences(rule, '2030-11-01', '2031-03-31')).toEqual([
    '2030-11-30',
    '2030-12-31',
    '2031-01-31',
    '2031-02-28',
    '2031-03-31',
  ]);
});

test('longer rhythms land on the right months', () => {
  expect(occurrences({ cadence: 'quarterly', anchor: '2030-01-15' }, '2030-02-01', '2030-12-31')).toEqual([
    '2030-04-15',
    '2030-07-15',
    '2030-10-15',
  ]);
  expect(occurrences({ cadence: 'bimonthly', anchor: '2030-01-10' }, '2030-01-01', '2030-06-30')).toHaveLength(3);
  expect(occurrences({ cadence: 'semiannual', anchor: '2030-01-10' }, '2030-01-01', '2030-12-31')).toHaveLength(2);
  expect(occurrences({ cadence: 'yearly', anchor: '2028-02-29' }, '2029-01-01', '2032-12-31')).toEqual([
    '2029-02-28',
    '2030-02-28',
    '2031-02-28',
    '2032-02-29',
  ]);
  expect(occurrences({ cadence: 'fourweekly', anchor: '2030-01-01' }, '2030-01-01', '2030-03-01')).toEqual([
    '2030-01-01',
    '2030-01-29',
    '2030-02-26',
  ]);
});

test('next date includes today', () => {
  expect(nextOccurrence({ cadence: 'weekly', anchor: '2030-11-15' }, '2030-11-22')).toBe('2030-11-22');
  expect(nextOccurrence({ cadence: 'monthly', anchor: '2030-11-15' }, '2030-11-16')).toBe('2030-12-15');
});

test('yearly totals and weekly shares', () => {
  expect(yearlyTotal(1000, 'weekly')).toBe(52000);
  expect(yearlyTotal(1000, 'biweekly')).toBe(26000);
  expect(yearlyTotal(1000, 'fourweekly')).toBe(13000);
  expect(yearlyTotal(1000, 'monthly')).toBe(12000);
  expect(yearlyTotal(1000, 'bimonthly')).toBe(6000);
  expect(yearlyTotal(1000, 'quarterly')).toBe(4000);
  expect(yearlyTotal(1000, 'semiannual')).toBe(2000);
  expect(yearlyTotal(1000, 'yearly')).toBe(1000);
  expect(perWeek(1000, 'weekly')).toBe(1000);
  expect(Math.round(perWeek(5200, 'yearly'))).toBe(100);
});
