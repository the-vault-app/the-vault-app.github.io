import { addDays, addMonths, diffDays, type ISODate } from './dates';
import type { Cents } from './money';

export type Cadence = 'weekly' | 'biweekly' | 'fourweekly' | 'monthly' | 'bimonthly' | 'quarterly' | 'semiannual' | 'yearly';

interface Step {
  days?: number;
  months?: number;
  perYear: number;
}

export const CADENCES: Record<Cadence, Step> = {
  weekly: { days: 7, perYear: 52 },
  biweekly: { days: 14, perYear: 26 },
  fourweekly: { days: 28, perYear: 13 },
  monthly: { months: 1, perYear: 12 },
  bimonthly: { months: 2, perYear: 6 },
  quarterly: { months: 3, perYear: 4 },
  semiannual: { months: 6, perYear: 2 },
  yearly: { months: 12, perYear: 1 },
};

export interface Schedule {
  cadence: Cadence;
  /** Any one real date of the series. */
  anchor: ISODate;
  /** Day of the month it aims for, when it isn't the anchor's own day (31 means "last day"). */
  day?: number | undefined;
}

const at = ({ cadence, anchor, day }: Schedule, n: number): ISODate => {
  const step = CADENCES[cadence];
  return step.days ? addDays(anchor, n * step.days) : addMonths(anchor, n * step.months!, day ?? +anchor.slice(8, 10));
};

/** Average days between two dates of the series. */
export const cadenceDays = (cadence: Cadence): number => {
  const step = CADENCES[cadence];
  return step.days ?? (step.months! * 365.25) / 12;
};

/** Every date from `from` to `to`, both included. */
export function occurrences(schedule: Schedule, from: ISODate, to: ISODate): ISODate[] {
  const found: ISODate[] = [];
  // Start a little early: month lengths make the estimate slightly off.
  let n = Math.floor(diffDays(schedule.anchor, from) / cadenceDays(schedule.cadence)) - 1;
  for (let date = at(schedule, n); date <= to; date = at(schedule, ++n)) {
    if (date >= from) found.push(date);
  }
  return found;
}

export function nextOccurrence(schedule: Schedule, onOrAfter: ISODate): ISODate {
  let n = Math.floor(diffDays(schedule.anchor, onOrAfter) / cadenceDays(schedule.cadence)) - 1;
  let date = at(schedule, n);
  while (date < onOrAfter) date = at(schedule, ++n);
  return date;
}

export const yearlyTotal = (cents: Cents, cadence: Cadence): Cents => cents * CADENCES[cadence].perYear;

export const perWeek = (cents: Cents, cadence: Cadence): number => yearlyTotal(cents, cadence) / 52;
