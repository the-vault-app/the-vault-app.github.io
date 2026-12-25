import type { Id } from '../data/model';
import { addDays, diffDays, type ISODate, maxDate, weekEndOf, weekStartOf } from './dates';
import { type GoalNeed, shareOut } from './goals';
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
  /** Savings goals, the oldest first. They only get what the bills leave. */
  goals?: readonly GoalNeed[];
  /** Money the goals already hold. It isn't in `available`. */
  held?: Cents;
  /** Never allow more than this in a week, what goes to the goals included. */
  cap?: Cents | null;
}

/** The tightest day: what comes in and goes out before it decides the weekly number. */
export interface Limit {
  date: ISODate;
  weeks: number;
  pay: Cents;
  bills: Cents;
  goals: Cents;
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
  /** What the goals still get this week. */
  goals: ReadonlyMap<Id, Cents>;
  /** What the bills leave from each week on, until the end of the plan. */
  rooms: readonly Cents[];
  /** What they leave all the way to the end. A goal can't have more. */
  free: Cents;
  /** It's the goals that leave nothing to spend. */
  squeezed: boolean;
}

const upTo = (items: readonly DatedMoney[], date: ISODate): Cents => sum(items.filter((item) => item.date <= date).map((item) => item.cents));

/**
 * The most you can spend every week and still cover every known bill until the target date.
 * Checked on each bill's day, right before each pay and at the end of each week, as if the week's money was already gone.
 */
export function planWeek({ today, weekStartsOn, available, spent, uncounted = 0, bills, pay = [], until, goals = [], held = 0, cap = null }: WeekInput): WeekPlan {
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

  const checks = days.map((date) => ({ date, weeks: Math.floor(diffDays(start, date) / 7) + 1, pay: upTo(coming, date), bills: upTo(due, date) }));
  // What is left on the tightest day from each week on.
  const rooms = Array.from({ length: checks.at(-1)!.weeks }, () => Infinity);
  for (const { weeks, pay: came, bills: went } of checks) rooms[weeks - 1] = Math.min(rooms[weeks - 1]!, available + came - went);
  for (let week = rooms.length - 2; week >= 0; week--) rooms[week] = Math.min(rooms[week]!, rooms[week + 1]!);
  const shares = shareOut(goals, start, rooms);
  let given = 0;
  const givenBy = shares.map((week) => (given += sum([...week.values()])));
  const already = sum(goals.map(({ put }) => put));
  const capIn = (week: number): Cents | null => cap === null ? null : cap - sum([...(shares[week]?.values() ?? [])]) - (week ? 0 : already);

  const highest = (money: Cents, skip: number, withGoals = true): { most: number; limit: Limit | null } => {
    let most = Infinity;
    let limit: Limit | null = null;
    for (const check of checks) {
      const { weeks } = check;
      if (weeks <= skip) continue;
      const found = { ...check, goals: withGoals ? givenBy[weeks - 1]! : 0 };
      const each = (money + found.pay - found.bills - found.goals) / (weeks - skip);
      if (each < most) {
        most = each;
        limit = found;
      }
    }
    return { most, limit };
  };
  const capAt = (amount: number, most: Cents | null): Cents => Math.max(0, Math.floor(most === null ? amount : Math.min(amount, most)));

  const base = available + spent - uncounted;
  const now = highest(base, 0);
  const later = highest(available, 1);
  const allowance = capAt(now.most, capIn(0));
  const next = later.limit ? capAt(later.most, capIn(1)) : null;
  // Without the goals there would be something. What was already spent this week isn't money that's left.
  const free = (money: Cents, skip: number) => capAt(highest(money + held, skip, false).most, cap) > 0;
  const squeezed = given + already + held > 0 && allowance <= spent && (allowance === 0 ? free(base, 0) : next === 0 && free(available, 1));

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
    next,
    limit: now.limit!,
    capped: cap !== null && capIn(0)! < now.most,
    short,
    goals: shares[0]!,
    rooms,
    free: Math.max(0, rooms[0]!),
    squeezed,
  };
}
