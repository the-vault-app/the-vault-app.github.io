import type { Id, Recurring, Transaction } from '../data/model';
import { addMonths, diffDays, type ISODate, isMonthEnd } from './dates';
import { KNOWN } from './merchantList';
import { isOperation } from './merchants';
import type { Cents } from './money';
import { type Cadence, CADENCES, cadenceDays, occurrences } from './schedule';
import { fold } from './text';

export interface RepeatSuggestion {
  key: string;
  name: string;
  merchant: string;
  accountId: Id;
  categoryId: Id;
  cadence: Cadence;
  /** The last time it was seen. */
  anchor: ISODate;
  day?: number | undefined;
  cents: Cents;
  min: Cents;
  max: Cents;
  seen: number;
  /** pattern: it came back regularly. subscription: seen once, but it's a known subscription. */
  why: 'pattern' | 'subscription';
}

const SUBSCRIPTIONS = new Set(KNOWN.filter(([, , , sub]) => sub).map(([name]) => fold(name)));
/** People go back to these all the time, so a pattern needs more proof. */
const EVERYDAY = new Set(['groceries', 'eating', 'transport', 'shopping', 'alcohol', 'fun', 'other']);
/** How many days a payment may drift, for weekends and holidays. */
const DRIFT: Record<Cadence, number> = { weekly: 1, biweekly: 2, fourweekly: 2, monthly: 4, bimonthly: 5, quarterly: 6, semiannual: 8, yearly: 12 };

const byDate = (a: Transaction, b: Transaction) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** Purchases that were given back are no bills. */
function withoutReversals(txs: readonly Transaction[]): Transaction[] {
  const cancelled = new Set<Id>();
  const bought = txs.filter((tx) => tx.cents < 0);
  for (const back of txs.filter((tx) => tx.cents > 0)) {
    const match = bought
      .filter((tx) => !cancelled.has(tx.id) && tx.merchant === back.merchant && tx.cents === -back.cents && tx.date <= back.date && diffDays(tx.date, back.date) <= 45)
      .at(-1);
    if (match) cancelled.add(match.id);
  }
  return bought.filter((tx) => !cancelled.has(tx.id));
}

/** Splits one merchant's payments into groups of similar amounts. */
function byAmount(txs: readonly Transaction[], spread: number): Transaction[][] {
  const groups: Transaction[][] = [];
  for (const tx of [...txs].sort((a, b) => b.cents - a.cents)) {
    const group = groups.at(-1);
    if (group && -tx.cents <= -group[0]!.cents * (1 + spread)) group.push(tx);
    else groups.push([tx]);
  }
  return groups.map((group) => group.sort(byDate));
}

interface Fit {
  cadence: Cadence;
  gaps: number;
  drift: number;
  day?: number;
}

function fit(dates: readonly ISODate[], cadence: Cadence): Fit | null {
  const { days, months } = CADENCES[cadence];
  const allowed = DRIFT[cadence];
  let gaps = 0;
  let drift = 0;
  const day = months ? usualDay(dates) : undefined;
  for (let i = 1; i < dates.length; i++) {
    const before = dates[i - 1]!;
    const date = dates[i]!;
    const steps = Math.round(diffDays(before, date) / cadenceDays(cadence));
    if (steps < 1) return null;
    const expected = days ? null : addMonths(before, steps * months!, day);
    const off = expected ? Math.abs(diffDays(expected, date)) : Math.abs(diffDays(before, date) - steps * days!);
    if (off > allowed) return null;
    gaps += steps - 1;
    drift += off / cadenceDays(cadence);
  }
  // A missed month now and then is fine. More holes than hits is chance.
  if (gaps > (dates.length - 1) / 2) return null;
  return { cadence, gaps, drift: drift / Math.max(1, dates.length - 1), ...(day !== undefined && { day }) };
}

/** The day of the month it aims for: the most frequent one, or 31 when it follows the end of the month. */
function usualDay(dates: readonly ISODate[]): number {
  if (dates.every(isMonthEnd) && dates.some((date) => date.slice(8) !== dates[0]!.slice(8))) return 31;
  const counts = new Map<number, number>();
  for (const date of dates) counts.set(+date.slice(8), (counts.get(+date.slice(8)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
}

function rhythm(dates: readonly ISODate[]): Fit | null {
  const fits = (Object.keys(CADENCES) as Cadence[])
    .filter((cadence) => cadence !== 'fourweekly' || dates.length >= 3)
    .flatMap((cadence) => fit(dates, cadence) ?? []);
  return fits.sort((a, b) => a.gaps - b.gaps || a.drift - b.drift || cadenceDays(b.cadence) - cadenceDays(a.cadence))[0] ?? null;
}

const alreadyKnown = (tx: Transaction, known: readonly Recurring[]) =>
  known.some((repeat) => repeat.merchant === tx.merchant && -tx.cents >= repeat.min * 0.7 && -tx.cents <= repeat.max * 1.4);

/** Looks for anything that comes back regularly. Nothing is counted as a bill until you confirm it. `links` are the payments that already belong to one. */
export function findRepeats(txs: readonly Transaction[], known: readonly Recurring[], links: ReadonlyMap<Id, Id> = new Map()): RepeatSuggestion[] {
  const spending = txs.filter((tx) => tx.kind === 'expense' && tx.source !== 'adjustment' && !['interest', 'quick', 'withdrawal'].includes(tx.merchant));
  const lastSeen = new Map<Id, ISODate>();
  for (const tx of txs) if (tx.date > (lastSeen.get(tx.accountId) ?? '')) lastSeen.set(tx.accountId, tx.date);

  const groups = new Map<string, Transaction[]>();
  for (const tx of withoutReversals(spending)) {
    if (!links.has(tx.id) && !alreadyKnown(tx, known)) groups.set(tx.merchant, [...(groups.get(tx.merchant) ?? []), tx]);
  }

  const found: RepeatSuggestion[] = [];
  for (const [merchant, all] of groups) {
    const everyday = EVERYDAY.has(all[0]!.categoryId) || isOperation(merchant);
    const before = found.length;
    const consider = (group: readonly Transaction[], needed: number) => {
      const amounts = group.map((tx) => -tx.cents);
      const last = group.at(-1)!;
      const min = Math.min(...amounts);
      const max = Math.max(...amounts);
      const steady = max - min <= Math.max(100, min * 0.02);
      // Two grocery trips of about the same amount, among many others, are still just groceries.
      if (everyday && !steady && group.length < all.length) return;
      if (group.length < (steady ? needed : Math.max(3, needed))) return;
      const dates = [...new Set(group.map((tx) => tx.date))];
      const best = dates.length > 1 ? rhythm(dates) : null;
      if (!best) return;
      const quietFor = diffDays(last.date, lastSeen.get(last.accountId)!);
      if (quietFor > cadenceDays(best.cadence) * 1.6 + 5) return;
      found.push({
        key: `${merchant}|${best.cadence}|${Math.round(min / 100)}`,
        name: last.name,
        merchant,
        accountId: last.accountId,
        categoryId: last.categoryId,
        cadence: best.cadence,
        anchor: last.date,
        day: best.day,
        // A steady price follows the latest one. A changing bill is planned at its recent highest.
        cents: steady || (group.length > 2 && amounts.slice(0, -1).every((amount) => amount === amounts[0])) ? -last.cents : Math.max(...amounts.slice(-3)),
        min,
        max,
        seen: group.length,
        why: 'pattern',
      });
    };
    for (const group of byAmount(all, 0.15)) consider(group, everyday ? 3 : 2);
    // A bill such as electricity can move a lot between seasons, but comes back on time.
    if (found.length === before && !everyday && all.length >= 4) consider([...all].sort(byDate), 4);
    if (found.length === before && SUBSCRIPTIONS.has(merchant)) {
      const last = [...all].sort(byDate).at(-1)!;
      if (diffDays(last.date, lastSeen.get(last.accountId)!) <= 45) {
        const cents = -last.cents;
        found.push({
          key: `${merchant}|monthly|${Math.round(cents / 100)}`,
          name: last.name,
          merchant,
          accountId: last.accountId,
          categoryId: last.categoryId,
          cadence: 'monthly',
          anchor: last.date,
          day: +last.date.slice(8),
          cents,
          min: cents,
          max: cents,
          seen: all.length,
          why: 'subscription',
        });
      }
    }
  }
  return found.sort((a, b) => b.cents - a.cents);
}

export interface PaymentMatch {
  repeatId: Id;
  due: ISODate;
  tx: Transaction;
}

/** Without a merchant to look for, only these can be a bill paid by hand. */
const BY_HAND = new Set<string>(['interac-out', 'withdrawal', 'cheque', 'quick']);

function couldPay(repeat: Recurring, tx: Transaction): boolean {
  const cents = -tx.cents;
  if (repeat.merchant === 'card-payment') return tx.merchant === 'card-payment' && (!repeat.accountId || tx.accountId === repeat.accountId);
  if (repeat.merchant) return tx.merchant === repeat.merchant && cents >= repeat.min * 0.7 && cents <= repeat.max * 1.4;
  if (isOperation(tx.merchant) && !BY_HAND.has(tx.merchant)) return false;
  return tx.merchant === 'quick' ? cents === repeat.cents : Math.abs(cents - repeat.cents) <= repeat.cents * 0.03;
}

/** Says which payments belong to which confirmed bill. Each due date takes one payment, the closest. */
export function matchPayments(txs: readonly Transaction[], repeats: readonly Recurring[]): PaymentMatch[] {
  const matches: PaymentMatch[] = [];
  const used = new Set<Id>();
  const payments = txs.filter((tx) => tx.cents < 0 && tx.kind !== 'income').sort(byDate);
  for (const repeat of repeats) {
    if (repeat.status !== 'confirmed') continue;
    const taken = new Set<ISODate>();
    const take = (candidates: readonly Transaction[], reach: number) => {
      if (!candidates.length) return;
      const pairs = occurrences(repeat, addMonths(candidates[0]!.date, -1), addMonths(candidates.at(-1)!.date, 1))
        .flatMap((due) => candidates.map((tx) => ({ due, tx, off: Math.abs(diffDays(due, tx.date)) })))
        .filter(({ off }) => off <= reach)
        .sort((a, b) => a.off - b.off);
      for (const { due, tx } of pairs) {
        if (taken.has(due) || used.has(tx.id)) continue;
        taken.add(due);
        used.add(tx.id);
        matches.push({ repeatId: repeat.id, due, tx });
      }
    };
    // What you linked by hand comes first, however far from the date.
    const linked = payments.filter((tx) => tx.recurringId === repeat.id);
    take(linked, cadenceDays(repeat.cadence));
    for (const tx of linked) {
      if (used.has(tx.id)) continue;
      used.add(tx.id);
      matches.push({ repeatId: repeat.id, due: tx.date, tx });
    }
    const reach = repeat.merchant === 'card-payment' ? 15 : DRIFT[repeat.cadence] + 2;
    take(payments.filter((tx) => !tx.recurringId && couldPay(repeat, tx)), reach);
  }
  return matches;
}

export const linkRepeats = (txs: readonly Transaction[], repeats: readonly Recurring[]): Map<Id, Id> =>
  new Map(matchPayments(txs, repeats).map(({ tx, repeatId }) => [tx.id, repeatId]));

/** What the next payment should be. Follows what was really paid since you last set the amount, on the safe side when it varies. */
export function nextAmount(repeat: Recurring, paid: readonly Transaction[]): Cents {
  if (repeat.merchant === 'card-payment' || !paid.some((tx) => tx.date > (repeat.setOn ?? repeat.anchor))) return repeat.cents;
  return Math.max(...[...paid].sort(byDate).slice(-3).map((tx) => -tx.cents));
}
