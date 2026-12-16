import { addDays, type ISODate, toISO } from '../../core/dates';
import { type Cents, parseAmount } from '../../core/money';
import { fold } from '../../core/text';

// Month names in both languages, shortened or not, without accents.
const MONTHS: readonly RegExp[] = [
  /^jan/, /^(fev|feb)/, /^mar/, /^(avr|apr)/, /^(mai|may)/, /^(juin|jun)/, /^(juil|jul)/, /^(aou|aug)/, /^sep/, /^oct/, /^nov/, /^dec/,
];
const monthOf = (word: string): number => MONTHS.findIndex((name) => name.test(word)) + 1;

const MONTH = '(jan|fev|feb|mar|avr|apr|mai|may|jui|jun|jul|aou|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DAY_FIRST = `(\\d{1,2})(?:er)? ${MONTH}`;
const MONTH_FIRST = `${MONTH} (\\d{1,2})`;
const FULL = new RegExp(`(?:${DAY_FIRST},? (\\d{4}))|(?:${MONTH_FIRST},? (\\d{4}))`, 'g');
const SHORT = new RegExp(`^(?:${DAY_FIRST}|${MONTH_FIRST})$`);

export interface DayMonth {
  day: number;
  month: number;
}

/** "2 nov" or "Nov 2", from already folded text. */
export function dayMonth(text: string): DayMonth | null {
  const match = SHORT.exec(text);
  if (!match) return null;
  const word = /[a-z]+/.exec(text.replace(/^\d+er/, ''))![0];
  const day = Number(/\d+/.exec(text)![0]);
  const month = monthOf(word);
  return month && day >= 1 && day <= 31 ? { day, month } : null;
}

/**
 * The dates that open a row, after its reference number: "001 nov 15 nov 16".
 * Some files store a whole row as one text: the words behind the dates are then in `rest`.
 */
export function leadingDates(text: string, most: number): { dates: DayMonth[]; rest: string } {
  const words = text.replace(/^\d{3,} /, '').split(' ');
  const dates: DayMonth[] = [];
  while (dates.length < most) {
    const date = dayMonth(fold(words.slice(0, 2).join(' ')));
    if (!date) break;
    dates.push(date);
    words.splice(0, 2);
  }
  return { dates, rest: dates.length ? words.join(' ') : '' };
}

/** Every complete date in folded text, in reading order. */
export function fullDates(text: string): ISODate[] {
  return [...text.matchAll(FULL)].flatMap((match) => {
    const found = dayMonth(match[0].replace(/,? \d{4}$/, ''));
    return found ? [toISO(Number(match[3] ?? match[6]), found.month, found.day)] : [];
  });
}

/** A range such as "1 novembre au 30 novembre 2026". The first year may be missing. */
export function dateRange(text: string): { from: ISODate; to: ISODate } | null {
  const range = new RegExp(`(?:${DAY_FIRST}|${MONTH_FIRST})(?:,? (\\d{4}))? ?(?:au|to|a|-|–) ?((?:${DAY_FIRST}|${MONTH_FIRST}),? \\d{4})`).exec(text);
  if (!range) return null;
  const to = fullDates(range[6]!)[0];
  const start = dayMonth(range[0].split(/,? \d{4}| au | to | a | ?[-–] ?/)[0]!);
  if (!to || !start) return null;
  const year = range[5] ? Number(range[5]) : yearFor(start, to);
  return { from: toISO(year, start.month, start.day), to };
}

const yearFor = ({ day, month }: DayMonth, to: ISODate): number => {
  const year = Number(to.slice(0, 4));
  return toISO(year, month, day) > to ? year - 1 : year;
};

/** Statement rows leave the year out: it is the latest one that isn't after the statement. */
export const dateOf = (found: DayMonth, to: ISODate): ISODate => toISO(yearFor(found, addDays(to, 7)), found.month, found.day);

const AMOUNT = /^(?:[-−] ?)?\$? ?\d{1,3}(?:[ , ]?\d{3})*[.,]\d{2} ?(?:\$|-|cr)?$/i;
export const amountIn = (text: string): Cents | null => (AMOUNT.test(text) ? parseAmount(text) : null);

// "au 10 nov 30 840,00": the year is no part of the amount.
const DATED = new RegExp(`(?<![\\d.,])(?:${DAY_FIRST}|${MONTH_FIRST})[,/]? ?(?:\\d{4}|\\d{2})(?![\\d.,])`, 'g');

/** The first amount that follows a label, with its sign. */
export function amountAfter(text: string, label: RegExp): Cents | null {
  const at = label.exec(text);
  if (!at) return null;
  const rest = text.slice(at.index + at[0].length).replace(DATED, ' ');
  const found = /(?:[-−] ?)?\$? ?\d{1,3}(?:[ ,]\d{3})*[.,]\d{2}(?!\d| ?%)(?: ?(?:-|cr)(?![a-z0-9]))?/.exec(rest);
  return found ? parseAmount(found[0]) : null;
}
