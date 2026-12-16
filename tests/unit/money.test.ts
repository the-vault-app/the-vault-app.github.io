import { expect, test } from 'vitest';
import { formatMoney, parseAmount } from '../../src/core/money';

test.each([
  ['1 234,56 $', 123456],
  ['1 234,56 $', 123456],
  ['1 234,56', 123456],
  ['$1,234.56', 123456],
  ['1,234,567.89', 123456789],
  ['12,34', 1234],
  ['0.05', 5],
  ['25', 2500],
  ['25.5', 2550],
  ['1,234', 123400],
  ['.75', 75],
  ['155.96-', -15596],
  ['- 87,10', -8710],
  ['− 87,10', -8710],
  ['-$5.00', -500],
  ['(5.00)', -500],
  ['12.00 CR', -1200],
])('reads %s', (text, cents) => {
  expect(parseAmount(text)).toBe(cents);
});

test.each(['', 'abc', '12 nov', '1.2.3', '--5', '12,345,6', '$', '1-800-555-0100'])('refuses %j', (text) => {
  expect(parseAmount(text)).toBeNull();
});

test('formats the way each language writes money', () => {
  expect(formatMoney(123456, 'en')).toBe('$1,234.56');
  expect(formatMoney(123456, 'fr').replace(/\s/g, ' ')).toBe('1 234,56 $');
  expect(formatMoney(-500, 'en')).toBe('−$5.00');
  expect(formatMoney(-500, 'fr').replace(/\s/g, ' ')).toBe('−5,00 $');
});

test('can drop cents, and can force a plus sign', () => {
  expect(formatMoney(14260, 'en', { cents: false })).toBe('$142');
  expect(formatMoney(500, 'en', { sign: 'always' })).toBe('+$5.00');
  expect(formatMoney(0, 'en', { sign: 'always' })).toBe('$0.00');
});

test('dropping cents never shows more money than there is', () => {
  expect(formatMoney(14299, 'en', { cents: false })).toBe('$142');
});
