import type { BalanceSnapshot, Id, ImportBatch, Transaction } from '../data/model';
import { POSTING_DAYS } from './balances';
import { addDays, diffDays, type ISODate, maxDate, minDate } from './dates';
import type { Cents } from './money';
import type { DatedMoney } from './weekly';

export interface Span {
  from: ISODate;
  to: ISODate;
}

/** Days for which everything that happened on an account is known: inside a statement or a download, or between two balances you confirmed. */
export function knownSpans(accountId: Id, batches: Iterable<ImportBatch>, snapshots: Iterable<BalanceSnapshot>): Span[] {
  const spans: Span[] = [...batches]
    .filter((batch) => batch.accountId === accountId)
    // The bank can still add something to the last days of a download.
    .map(({ from, to, download }) => ({ from, to: download ? addDays(to, -POSTING_DAYS) : to }))
    .filter(({ from, to }) => from <= to);
  const known = [...snapshots].filter((snapshot) => snapshot.accountId === accountId).sort((a, b) => (a.date < b.date ? -1 : 1));
  known.forEach((snapshot, i) => {
    const before = known[i - 1];
    if (before && snapshot.from === 'you' && before.date < snapshot.date) spans.push({ from: addDays(before.date, 1), to: snapshot.date });
  });
  const joined: Span[] = [];
  for (const span of spans.sort((a, b) => (a.from < b.from ? -1 : 1))) {
    const last = joined.at(-1);
    if (last && span.from <= addDays(last.to, 1)) last.to = maxDate(last.to, span.to);
    else joined.push({ ...span });
  }
  return joined;
}

export interface Pace {
  /** Average spending per week, bills left out. */
  weekly: Cents;
  /** How many days it was learned from. */
  days: number;
  from: ISODate;
  to: ISODate;
}

interface PaceInput {
  txs: readonly Transaction[];
  spans: ReadonlyMap<Id, readonly Span[]>;
  today: ISODate;
  counts: (tx: Transaction) => boolean;
}

/** Four weeks ago weighs half as much as today. */
const HALF_LIFE = 28;
const ENOUGH_DAYS = 14;

/** Your real weekly spending. Each account is averaged over its own known days, then added up. */
export function weeklyPace({ txs, spans, today, counts }: PaceInput): Pace | null {
  const weight = (date: ISODate) => 0.5 ** (diffDays(date, today) / HALF_LIFE);
  let weekly = 0;
  let days = 0;
  let from = today;
  let to = '';
  for (const [accountId, known] of spans) {
    let total = 0;
    let length = 0;
    for (const span of known) {
      const end = minDate(span.to, today);
      for (let date = span.from; date <= end; date = addDays(date, 1)) {
        total += weight(date);
        length += 1;
      }
    }
    if (length < ENOUGH_DAYS) continue;
    let spent = 0;
    for (const tx of txs) {
      if (tx.accountId === accountId && counts(tx) && known.some((span) => span.from <= tx.date && tx.date <= span.to)) spent -= tx.cents * weight(tx.date);
    }
    weekly += (spent / total) * 7;
    days = Math.max(days, length);
    from = minDate(from, known[0]!.from);
    to = maxDate(to, known.at(-1)!.to);
  }
  return days ? { weekly: Math.max(0, Math.round(weekly)), days, from, to } : null;
}

export interface Lasts {
  weeks: number;
  /** The last day there is enough. */
  until: ISODate;
  /** Two years or more. */
  steady: boolean;
}

const MOST_WEEKS = 104;

/** Follows your real pace day by day, with the real bills on their real dates. */
export function moneyLasts({ today, available, weekly, bills, pay }: { today: ISODate; available: Cents; weekly: Cents; bills: readonly DatedMoney[]; pay: readonly DatedMoney[] }): Lasts {
  const change = new Map<ISODate, Cents>();
  for (const { date, cents } of pay) change.set(maxDate(date, today), (change.get(maxDate(date, today)) ?? 0) + cents);
  for (const { date, cents } of bills) change.set(maxDate(date, today), (change.get(maxDate(date, today)) ?? 0) - cents);
  let money = available;
  const most = MOST_WEEKS * 7;
  for (let day = 0; day <= most; day++) {
    const date = addDays(today, day);
    money += change.get(date) ?? 0;
    if (money - Math.round((weekly * day) / 7) < 0) {
      const lasted = Math.max(0, day - 1);
      return { weeks: Math.floor(lasted / 7), until: addDays(today, lasted), steady: false };
    }
  }
  return { weeks: MOST_WEEKS, until: addDays(today, most), steady: true };
}
