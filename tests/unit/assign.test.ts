import fc from 'fast-check';
import { expect, test } from 'vitest';
import { assign, LAST_RESORT } from '../../src/core/assign';

/** The best possible, by trying everything. */
function best(costs: number[][], leave: number[]): number {
  const go = (row: number, taken: number): number =>
    row === costs.length
      ? 0
      : Math.min(leave[row]! + go(row + 1, taken), ...costs[row]!.map((cost, col) => (cost === Infinity || taken & (1 << col) ? Infinity : cost + go(row + 1, taken | (1 << col)))));
  return go(0, 0);
}

test('finds the cheapest way, and leaves a row alone as a last resort when told so', () => {
  const cell = fc.oneof({ weight: 1, arbitrary: fc.constant(Infinity) }, { weight: 2, arbitrary: fc.integer({ min: 0, max: 9 }) });
  const table = fc.integer({ min: 0, max: 5 }).chain((width) => fc.array(fc.record({ costs: fc.array(cell, { minLength: width, maxLength: width }), leave: fc.oneof(fc.integer({ min: 0, max: 9 }), fc.constant(LAST_RESORT)) }), { maxLength: 5 }));
  fc.assert(
    fc.property(table, (rows) => {
      const costs = rows.map((row) => row.costs);
      const leave = rows.map((row) => row.leave);
      const columns = assign(costs, leave);
      const used = columns.filter((col) => col !== null);
      expect(new Set(used).size).toBe(used.length);
      const cost = columns.reduce<number>((sum, col, row) => sum + (col === null ? leave[row]! : costs[row]![col]!), 0);
      expect(cost).toBe(best(costs, leave));
    }),
    { numRuns: 2000 },
  );
});

test('stays quick with a month of identical coffees', () => {
  const costs = Array.from({ length: 80 }, (_, i) => Array.from({ length: 80 }, (_, j) => (Math.abs(i - j) <= 4 ? Math.abs(i - j) : Infinity)));
  const start = performance.now();
  expect(assign(costs, costs.map(() => LAST_RESORT))).toEqual(costs.map((_, i) => i));
  expect(performance.now() - start).toBeLessThan(500);
});
