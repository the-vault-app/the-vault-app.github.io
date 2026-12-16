import { expect, test } from 'vitest';
import { addDays, addMonths, diffDays, todayISO, weekEndOf, weekStartOf } from '../../src/core/dates';

test('today is the local date, even just before midnight', () => {
  expect(todayISO(new Date(2030, 0, 5, 23, 59))).toBe('2030-01-05');
});

test('adds days across months, years and daylight saving', () => {
  expect(addDays('2030-12-31', 1)).toBe('2031-01-01');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2030-03-09', 2)).toBe('2030-03-11');
  expect(diffDays('2030-12-25', '2031-01-01')).toBe(7);
  expect(diffDays('2031-01-01', '2030-12-25')).toBe(-7);
});

test('a month later lands on the last day when the month is short', () => {
  expect(addMonths('2030-01-31', 1)).toBe('2030-02-28');
  expect(addMonths('2030-02-28', 1, 31)).toBe('2030-03-31');
  expect(addMonths('2030-11-30', 1, 31)).toBe('2030-12-31');
  expect(addMonths('2030-12-15', 1)).toBe('2031-01-15');
  expect(addMonths('2031-01-15', -1)).toBe('2030-12-15');
});

test('the week runs Friday to Thursday', () => {
  // 2030-11-15 is a Friday
  expect(weekStartOf('2030-11-15')).toBe('2030-11-15');
  expect(weekStartOf('2030-11-21')).toBe('2030-11-15');
  expect(weekEndOf('2030-11-15')).toBe('2030-11-21');
  expect(weekStartOf('2030-11-14')).toBe('2030-11-08');
});

test('the week can start on another day', () => {
  expect(weekStartOf('2030-11-15', 1)).toBe('2030-11-11');
});
