import { addDays, diffDays, type ISODate, maxDate, weekEndOf, weekStartOf } from './dates';
import { type Cents, sum } from './money';

export interface DatedMoney {
  date: ISODate;
  /** Always positive. */
  cents: Cents;
}

export interface WeekInput {
  today: ISODate;
  weekStartsOn?: number;
  /** Money you can spend right now, all accounts together. */
  available: Cents;
  /** Already spent this week, bills left out. */
  spent: Cents;
  /** The part of it that never came out of that money: cash the app didn't know about, or old card debt. */
  uncounted?: Cents;
  /** Bills still to come. */
  bills: readonly DatedMoney[];
  /** Pay still to come. */
  pay?: readonly DatedMoney[];
  /** The money has to last at least this long. */
  until: ISODate;
  savings?: { weekly: Cents; done: Cents } | undefined;
  /** Never allow more than this in a week. */
  cap?: Cents | null;
}

/** The tightest day: what comes in and goes out before it decides the weekly number. */
export interface Limit {
  date: ISODate;
  weeks: number;
  pay: Cents;
  bills: Cents;
  savings: Cents;
}

export interface WeekPlan {
  start: ISODate;
  end: ISODate;
  /** Today included. */
  daysLeft: number;
  /** What the week started with. */
  base: Cents;
  allowance: Cents;
  spent: Cents;
  safe: Cents;
  over: Cents;
  /** Next week's amount if nothing more is spent this week. Null when the plan ends this week. */
  next: Cents | null;
  limit: Limit;
  capped: boolean;
  /** The first day the known bills can't be covered, even without spending anything more. */
  short: DatedMoney | null;
}

const upTo = (items: readonly DatedMoney[], date: ISODate): Cents => sum(items.filter((item) => item.date <= date).map((item) => item.cents));

/**
 * The most you can spend every week and still cover every known bill until the target date.
 * Checked on each bill's day, right before each pay and at the end of each week, as if the week's money was already gone.
 */
export function planWeek({ today, weekStartsOn, available, spent, uncounted = 0, bills, pay = [], until, savings, cap = null }: WeekInput): WeekPlan {
  const start = weekStartOf(today, weekStartsOn);
  const end = addDays(start, 6);
  const last = weekEndOf(maxDate(until, today), weekStartsOn);
  // Anything late is due now.
  const due = bills.map((bill) => ({ ...bill, date: maxDate(bill.date, today) }));
  const coming = pay.filter(({ date }) => date >= today);

  const dates = new Set<ISODate>(due.map(({ date }) => date).filter((date) => date <= last));
  for (let date = end; date <= last; date = addDays(date, 7)) dates.add(date);
  // Money that isn't in yet can't be spent.
  for (const { date } of coming) if (date > today && date <= last) dates.add(addDays(date, -1));
  const days = [...dates].sort();

  const savedBy = (weeks: number): Cents => (savings ? Math.max(0, savings.weekly - savings.done) + (weeks - 1) * savings.weekly : 0);
  const highest = (money: Cents, skip: number): { most: number; limit: Limit | null } => {
    let most = Infinity;
    let limit: Limit | null = null;
    for (const date of days) {
      const weeks = Math.floor(diffDays(start, date) / 7) + 1;
      if (weeks <= skip) continue;
      const found = { date, weeks, pay: upTo(coming, date), bills: upTo(due, date), savings: savedBy(weeks) };
      const each = (money + found.pay - found.bills - found.savings) / (weeks - skip);
      if (each < most) {
        most = each;
        limit = found;
      }
    }
    return { most, limit };
  };
  const capAt = (amount: number): Cents => Math.max(0, Math.floor(cap === null ? amount : Math.min(amount, cap)));

  const base = available + spent - uncounted;
  const now = highest(base, 0);
  const later = highest(available, 1);
  const allowance = capAt(now.most);

  let short: DatedMoney | null = null;
  for (const date of [...new Set([today, ...days])].sort()) {
    const left = available + upTo(coming, date) - upTo(due, date);
    if (left < 0) {
      short = { date, cents: -left };
      break;
    }
  }

  return {
    start,
    end,
    daysLeft: diffDays(today, end) + 1,
    base,
    allowance,
    spent,
    safe: Math.max(0, allowance - spent),
    over: Math.max(0, spent - allowance),
    next: later.limit ? capAt(later.most) : null,
    limit: now.limit!,
    capped: cap !== null && cap < now.most,
    short,
  };
}
