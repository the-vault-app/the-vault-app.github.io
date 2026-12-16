/** A local calendar day, `YYYY-MM-DD`. Compares correctly as plain text. */
export type ISODate = string;

const DAY = 86_400_000;
const pad = (n: number, size = 2) => String(n).padStart(size, '0');

export const toISO = (year: number, month: number, day: number): ISODate => `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

/** Days since 1970, so date maths never meets time zones or daylight saving. */
const toDays = (date: ISODate) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / DAY;
const fromDays = (days: number): ISODate => new Date(days * DAY).toISOString().slice(0, 10);

export const todayISO = (now = new Date()): ISODate => toISO(now.getFullYear(), now.getMonth() + 1, now.getDate());

export const addDays = (date: ISODate, days: number): ISODate => fromDays(toDays(date) + days);

/** Days from `a` to `b`. Negative when `b` is earlier. */
export const diffDays = (a: ISODate, b: ISODate): number => toDays(b) - toDays(a);

export const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Keeps `day` when the month has it, otherwise uses the month's last day. */
export function addMonths(date: ISODate, months: number, day = +date.slice(8, 10)): ISODate {
  const index = +date.slice(0, 4) * 12 + (+date.slice(5, 7) - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return toISO(year, month, Math.min(day, daysInMonth(year, month)));
}

export const isMonthEnd = (date: ISODate): boolean => +date.slice(8, 10) === daysInMonth(+date.slice(0, 4), +date.slice(5, 7));

/** 0 is Sunday, 5 is Friday. */
export const weekday = (date: ISODate): number => (((toDays(date) + 4) % 7) + 7) % 7;

export const FRIDAY = 5;

export const weekStartOf = (date: ISODate, startsOn = FRIDAY): ISODate => addDays(date, -((weekday(date) - startsOn + 7) % 7));
export const weekEndOf = (date: ISODate, startsOn = FRIDAY): ISODate => addDays(weekStartOf(date, startsOn), 6);

export const monthOf = (date: ISODate): string => date.slice(0, 7);
export const minDate = (a: ISODate, b: ISODate): ISODate => (a < b ? a : b);
export const maxDate = (a: ISODate, b: ISODate): ISODate => (a > b ? a : b);
