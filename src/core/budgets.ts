import type { Budget, Id, Transaction } from '../data/model';
import { daysInMonth, type ISODate, weekEndOf, weekStartOf } from './dates';
import type { Cents } from './money';

export type Tone = 'gold' | 'amber' | 'red';

export function toneOf(used: Cents, limit: Cents): Tone {
  if (limit <= 0) return used > 0 ? 'red' : 'gold';
  if (used * 10 >= limit * 9) return 'red';
  return used * 4 >= limit * 3 ? 'amber' : 'gold';
}

/** Everything spent per category, bills included, money back taken off. */
export function spentByCategory(txs: Iterable<Transaction>, from: ISODate, to: ISODate): Map<Id, Cents> {
  const spent = new Map<Id, Cents>();
  for (const tx of txs) {
    if (tx.kind === 'expense' && tx.date >= from && tx.date <= to) spent.set(tx.categoryId, (spent.get(tx.categoryId) ?? 0) - tx.cents);
  }
  return spent;
}

export function periodOf(period: Budget['period'], today: ISODate, weekStartsOn?: number): { from: ISODate; to: ISODate } {
  if (period === 'week') return { from: weekStartOf(today, weekStartsOn), to: weekEndOf(today, weekStartsOn) };
  const month = today.slice(0, 7);
  return { from: `${month}-01`, to: `${month}-${daysInMonth(+today.slice(0, 4), +today.slice(5, 7))}` };
}

export interface BudgetStatus {
  budget: Budget;
  from: ISODate;
  to: ISODate;
  spent: Cents;
  /** Below zero when the limit is passed. */
  left: Cents;
  tone: Tone;
}

export function budgetStatus(budget: Budget, txs: Iterable<Transaction>, today: ISODate, weekStartsOn?: number): BudgetStatus {
  const { from, to } = periodOf(budget.period, today, weekStartsOn);
  const spent = Math.max(0, spentByCategory(txs, from, to).get(budget.categoryId) ?? 0);
  return { budget, from, to, spent, left: budget.cents - spent, tone: toneOf(spent, budget.cents) };
}

/** A round number just above what you usually spend. */
export function suggestBudget(usual: Cents): Cents {
  const step = usual < 5000 ? 500 : 1000;
  return Math.ceil(usual / step) * step;
}
