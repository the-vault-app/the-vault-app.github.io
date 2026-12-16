import { describe, expect, test } from 'vitest';
import { budgetStatus, suggestBudget, toneOf } from '../../src/core/budgets';
import type { Budget } from '../../src/data/model';
import { makeTx } from '../fixtures/world';

const budget = (more: Partial<Budget> = {}): Budget => ({ id: 'b', categoryId: 'eating', cents: 20000, period: 'month', createdAt: 1, ...more });
const ate = (date: string, cents: number, more = {}) => makeTx(date, cents, { categoryId: 'eating', ...more });

describe('budgets', () => {
  test('count this month only, refunds included, transfers and other categories left out', () => {
    const txs = [ate('2030-10-31', -9900), ate('2030-11-01', -5000), ate('2030-11-30', -4000), ate('2030-11-12', 1000, { kind: 'expense' }), ate('2030-11-12', -7000, { kind: 'transfer' }), ate('2030-11-12', -7000, { categoryId: 'fun' })];
    expect(budgetStatus(budget(), txs, '2030-11-15')).toMatchObject({ from: '2030-11-01', to: '2030-11-30', spent: 8000, left: 12000, tone: 'gold' });
  });

  test('a weekly budget follows your week, Friday to Thursday', () => {
    const txs = [ate('2030-11-07', -1000), ate('2030-11-08', -2000), ate('2030-11-14', -3000)];
    expect(budgetStatus(budget({ period: 'week' }), txs, '2030-11-12')).toMatchObject({ from: '2030-11-08', to: '2030-11-14', spent: 5000 });
  });

  test('gold, then amber from 75%, then red from 90%', () => {
    expect([0, 7499, 7500, 8999, 9000, 15000].map((spent) => toneOf(spent, 10000))).toEqual(['gold', 'gold', 'amber', 'amber', 'red', 'red']);
    expect(toneOf(100, 0)).toBe('red');
    expect(toneOf(0, 0)).toBe('gold');
  });

  test('more money back than spent shows zero', () => {
    expect(budgetStatus(budget(), [ate('2030-11-12', 5000, { kind: 'expense' })], '2030-11-15')).toMatchObject({ spent: 0, left: 20000 });
  });

  test('suggestions are round numbers close to a usual month', () => {
    expect([0, 1230, 4810, 18790, 63210].map(suggestBudget)).toEqual([0, 1500, 5000, 19000, 64000]);
  });
});
