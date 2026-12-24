import { addDays, addMonths, type ISODate, monthOf, weekday, weekEndOf } from './dates';
import { type Cents, sum } from './money';
import type { Bill, Summary } from './summary';

/** `YYYY-MM` */
export type Month = string;

export interface CalendarDay {
  date: ISODate;
  /** False for the days that only fill up the first and last week. */
  inMonth: boolean;
  bills: Bill[];
  /** What its bills cost. The ones that never went out cost nothing. */
  cents: Cents;
  /** Pay that came in, or should. */
  pay: Cents;
  /**
   * short: the first day there isn't enough money. due: something is still to be paid.
   * paid: all of it is proven. passed: it should be out by now. missing: the statement doesn't have it.
   */
  look: 'short' | 'due' | 'paid' | 'passed' | 'missing' | null;
}

export interface BillMonth {
  month: Month;
  /** Full weeks, Sunday first. */
  days: CalendarDay[];
  bills: Bill[];
  total: Cents;
  /** The part that still has to be paid. */
  left: Cents;
}

const SUNDAY = 0;
const MONTHS_AHEAD = 12;

export const shiftMonth = (month: Month, by: number): Month => monthOf(addMonths(`${month}-01`, by));

/** From the first month with data to a year ahead. */
export const monthsShown = ({ today, since }: Summary): { first: Month; last: Month } => ({ first: monthOf(since), last: shiftMonth(monthOf(today), MONTHS_AHEAD) });

export const toPay = ({ status }: Bill): boolean => status === 'due' || status === 'late';
const costOf = (bills: readonly Bill[]): Cents => sum(bills.filter(({ status }) => status !== 'missing').map(({ cents }) => cents));

function lookOf(bills: readonly Bill[], short: boolean): CalendarDay['look'] {
  if (short) return 'short';
  if (!bills.length) return null;
  if (bills.some(toPay)) return 'due';
  const out = bills.filter(({ status }) => status !== 'missing');
  if (!out.length) return 'missing';
  return out.every(({ status }) => status === 'paid') ? 'paid' : 'passed';
}

export function billMonth(summary: Summary, month: Month): BillMonth {
  const from = `${month}-01`;
  const to = addDays(addMonths(from, 1), -1);
  const bills = summary.billsBetween(from, to);
  const pays = [
    ...summary.txs.filter(({ kind, incomeType }) => kind === 'income' && incomeType === 'pay'),
    ...summary.paydays,
  ];
  const days: CalendarDay[] = [];
  for (let date = addDays(from, -weekday(from)); date <= weekEndOf(to, SUNDAY); date = addDays(date, 1)) {
    const inMonth = monthOf(date) === month;
    const own = inMonth ? bills.filter(({ due }) => due === date) : [];
    days.push({
      date,
      inMonth,
      bills: own,
      cents: costOf(own),
      pay: inMonth ? sum(pays.filter((pay) => pay.date === date).map(({ cents }) => cents)) : 0,
      look: lookOf(own, inMonth && date === summary.week.short?.date),
    });
  }
  return { month, days, bills, total: costOf(bills), left: costOf(bills.filter(toPay)) };
}
