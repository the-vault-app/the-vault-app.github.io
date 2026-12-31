import type { Id, Transaction, Wish } from '../data/model';
import { type ISODate, todayISO } from './dates';
import { type Cents, sum } from './money';
import type { Summary } from './summary';

/** Something you want waits this long before you decide. */
export const WAIT = 48 * 3_600_000;

export interface WishView {
  wish: Wish;
  /** The wait is over. */
  ready: boolean;
  /** Until then. */
  hours: number;
  /** The week has enough for it, and what that would leave. */
  covers: boolean;
  after: Cents;
}

/** The wishes still open: those to decide first, then the closest to it. */
export function wishViews(wishes: Iterable<Wish>, { week }: Pick<Summary, 'week'>, now: number): WishView[] {
  return [...wishes]
    .filter(({ outcome }) => !outcome)
    .sort((a, b) => a.decideAt - b.decideAt || a.createdAt - b.createdAt)
    .map((wish) => ({
      wish,
      ready: wish.decideAt <= now,
      hours: Math.max(0, Math.ceil((wish.decideAt - now) / 3_600_000)),
      covers: wish.cents <= week.safe,
      after: Math.max(0, week.safe - wish.cents),
    }));
}

/** What you didn't buy after all, this year. Never money to spend. */
export function shelf(wishes: Iterable<Wish>, today: ISODate): { cents: Cents; count: number } {
  const left = [...wishes].filter(({ outcome, decidedAt }) => outcome === 'skipped' && decidedAt !== undefined && todayISO(new Date(decidedAt)).slice(0, 4) === today.slice(0, 4));
  return { cents: sum(left.map(({ cents }) => cents)), count: left.length };
}

/** Purchases that could be this one, the closest in price first. The sales tax comes on top of the price you saw. */
export function purchasesLike({ txs, links, accounts }: Pick<Summary, 'txs' | 'links' | 'accounts'>, wish: Wish, wishes: Iterable<Wish>): Transaction[] {
  const taken = new Set<Id | undefined>([...wishes].map(({ txId }) => txId));
  const counts = new Set(accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => account.id));
  const off = ({ cents }: Transaction) => Math.abs(-cents - wish.cents);
  const since = todayISO(new Date(wish.createdAt));
  return txs
    .filter((tx) => tx.kind === 'expense' && tx.source !== 'adjustment' && tx.date >= since && -tx.cents >= wish.cents * 0.85 && -tx.cents <= wish.cents * 1.2 && counts.has(tx.accountId) && !links.has(tx.id) && !taken.has(tx.id))
    .sort((a, b) => off(a) - off(b));
}
