import type { EarlierTerms, Id, Recurring, Transaction } from '../data/model';
import { addDays, addMonths, diffDays, type ISODate, isMonthEnd, maxDate, minDate } from './dates';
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

/** Counts, or did until you stopped it: what was paid for it by then stays paid. */
export const hasDates = ({ status, earlier }: Recurring): boolean => status === 'confirmed' || !!earlier?.length;

/** One date of a bill, with the amount that was planned for it. */
export interface Due {
  due: ISODate;
  /** Where it is paid from. */
  accountId: Id | undefined;
  cents: Cents;
  from: Recurring['from'];
  /** It was due before you changed the payment. */
  earlier: boolean;
  /** The bank's minimum, for a later month than the one it was printed for: it shrinks with the debt. */
  shrinks: boolean;
}

/** A bill has no dates before the first one it was given. */
export const firstDue = ({ earlier, anchor }: Recurring): ISODate => earlier?.[0]?.anchor ?? anchor;

/** Every date from `from` to `to`. Changing a debt's payment starts with the next one: the dates before it stay as they were. */
export function duesOf(repeat: Recurring, from: ISODate, to: ISODate): Due[] {
  const found: Due[] = [];
  let start = from;
  for (const [i, terms] of (repeat.earlier ?? []).entries()) {
    if (i) start = maxDate(start, terms.anchor);
    for (const due of occurrences(terms, start, minDate(to, terms.until))) found.push({ due, accountId: terms.accountId, cents: terms.cents, from: terms.from, earlier: true, shrinks: terms.from === 'statement' && due > terms.anchor });
    start = maxDate(from, addDays(terms.until, 1));
  }
  if (repeat.status !== 'confirmed') return found;
  // A changed payment has no dates before the first one it was given.
  if (repeat.earlier?.length) start = maxDate(start, repeat.anchor);
  for (const due of occurrences(repeat, start, to)) found.push({ due, accountId: repeat.accountId, cents: repeat.cents, from: repeat.from, earlier: false, shrinks: repeat.from === 'statement' && due > repeat.anchor });
  return found;
}

/** How a bill was up to `until`. */
export function termsUntil({ earlier = [], cadence, anchor, day, cents, from, accountId, setOn, plannedOn }: Recurring, until: ISODate): Recurring['earlier'] {
  const terms = [...earlier, { until, cadence, anchor, day, cents, from, accountId, setOn, plannedOn }].map((one) => ({ ...one, until: minDate(one.until, until) }));
  // Terms that never had a date leave nothing behind. Their first one was only a plan.
  const used = terms.filter((one, i) => occurrences(one, i ? maxDate(one.anchor, addDays(terms[i - 1]!.until, 1)) : one.anchor, one.until).length);
  return used.length ? used : undefined;
}

/** Changes a bill from the day after `until`. `today` when you're the one who changes it. */
export function changeFrom(old: Recurring, next: Recurring, until: ISODate, today?: ISODate): Recurring {
  const same = (['cents', 'cadence', 'anchor', 'day', 'from', 'accountId'] as const).every((part) => next[part] === old[part]);
  return same ? { ...next, plannedOn: old.plannedOn, earlier: old.earlier } : { ...next, plannedOn: today, earlier: termsUntil(old, until) };
}

/** A bill as it was on one of its dates. */
export const onDay = (repeat: Recurring, due: ISODate): Omit<EarlierTerms, 'until'> => repeat.earlier?.find(({ until }) => due <= until) ?? repeat;

/** Whether a date was only picked after that day. Money that was gone by then went to an earlier one. */
function isPickedAfter(repeat: Recurring, due: ISODate, day: ISODate): boolean {
  const { plannedOn } = onDay(repeat, due);
  return !!plannedOn && day < plannedOn;
}

export interface PaymentMatch {
  repeatId: Id;
  due: ISODate;
  tx: Transaction;
}

/** Close enough to be the same bill. */
const isNear = (cents: Cents, usual: Cents) => Math.abs(cents - usual) <= Math.abs(usual) * 0.03;

/** Whether a bank line can be the payment you typed for a bill. Its merchant tells more than its amount. */
export function provesPayment(repeat: Recurring, typed: Cents, line: { cents: Cents; merchant: string }): boolean {
  const off = Math.abs(line.cents - typed);
  if (line.cents >= 0) return false;
  if (repeat.merchant) return line.merchant === repeat.merchant ? off <= Math.max(100, -typed * 0.15) : off === 0 && isOperation(line.merchant);
  return isOperation(line.merchant) && !BY_HAND.has(line.merchant) ? false : isNear(line.cents, typed);
}

/** Without a merchant to look for, only these can be a bill paid by hand. */
const BY_HAND = new Set<string>(['interac-out', 'withdrawal', 'cheque', 'quick']);

type Terms = Pick<Recurring, 'cents' | 'accountId'>;

/** Whether it can be the payment for one date of a bill. */
function couldPay(repeat: Recurring, tx: Transaction, cardOf: ReadonlyMap<Id, Id>, { cents: planned, accountId }: Terms): boolean {
  const cents = -tx.cents;
  if (repeat.merchant === 'card-payment') {
    const card = cardOf.get(tx.id);
    return tx.merchant === 'card-payment' && (card ? card === repeat.debtId : !accountId || tx.accountId === accountId);
  }
  if (repeat.merchant) return tx.merchant === repeat.merchant && cents >= repeat.min * 0.7 && cents <= repeat.max * 1.4;
  if (isOperation(tx.merchant) && !BY_HAND.has(tx.merchant)) return false;
  return tx.merchant === 'quick' ? cents === planned : isNear(cents, planned);
}

/** How far from its date a payment can be. */
const reachOf = (repeat: Recurring, due: ISODate): number => (repeat.merchant === 'card-payment' ? 15 : DRIFT[onDay(repeat, due).cadence] + 2);

/** The account a card's plan was paid from on a day. None before there was a plan. */
export function payerOn(plan: Recurring, day: ISODate): Id | undefined {
  const [near] = datesNear(plan, day, 15);
  if (near) return near.accountId;
  if (day < firstDue(plan)) return undefined;
  const then = [...(plan.earlier ?? []), plan].filter(({ plannedOn }) => !plannedOn || plannedOn <= day);
  return (then.find((terms) => 'until' in terms && day <= terms.until) ?? then.at(-1))?.accountId;
}

/** The dates of a card's plan that a payment on that day can be for, the closest one first. */
export const datesNear = (plan: Recurring, day: ISODate, reach: number): Due[] =>
  duesOf(plan, maxDate(firstDue(plan), addDays(day, -reach)), addDays(day, reach))
    .filter(({ due }) => !isPickedAfter(plan, due, day))
    .sort((a, b) => Math.abs(diffDays(a.due, day)) - Math.abs(diffDays(b.due, day)));

/** Whether it is the last payment of a loan. That one can be smaller than the others, and is only known by following the loan to its end. */
export const isLastPayment = (repeat: Recurring, due: ISODate, tx: Transaction, cents: Cents): boolean =>
  tx.cents < 0 &&
  tx.kind !== 'income' &&
  Math.abs(diffDays(due, tx.date)) <= reachOf(repeat, due) &&
  (repeat.merchant ? tx.merchant === repeat.merchant && isNear(-tx.cents, cents) : couldPay(repeat, tx, new Map(), { cents, accountId: undefined }));

/** Says which payments belong to which confirmed bill. Each due date takes one payment, the closest one of all bills together. `cardOf` knows which card a payment went to. */
export function matchPayments(txs: readonly Transaction[], repeats: readonly Recurring[], cardOf: ReadonlyMap<Id, Id> = new Map()): PaymentMatch[] {
  const matches: PaymentMatch[] = [];
  const used = new Set<Id>();
  const taken = new Set<string>();
  const payments = txs.filter((tx) => tx.cents < 0 && tx.kind !== 'income' && !tx.goal?.with).sort(byDate);
  const match = (repeat: Recurring, due: ISODate, tx: Transaction) => {
    taken.add(`${repeat.id}|${due}`);
    used.add(tx.id);
    matches.push({ repeatId: repeat.id, due, tx });
  };
  interface Pair {
    repeat: Recurring;
    date: Due;
    tx: Transaction;
    /** Days between the two. */
    off: number;
    /** The date was picked after this money was gone. */
    after: boolean;
  }
  const pairsOf = (repeat: Recurring, candidates: readonly Transaction[], reach: (due: ISODate) => number): Pair[] => {
    if (!candidates.length) return [];
    const first = repeat.earlier?.[0] ?? repeat;
    return duesOf(repeat, addMonths(candidates[0]!.date, -1), addMonths(candidates.at(-1)!.date, 1)).flatMap((date) => {
      const most = reach(date.due);
      // The first terms also say which older payments were for this bill. A card's plan is only about what comes next.
      const any = repeat.merchant !== 'card-payment' && onDay(repeat, date.due) === first;
      return candidates
        .map((tx): Pair => ({ repeat, date, tx, off: Math.abs(diffDays(date.due, tx.date)), after: !any && isPickedAfter(repeat, date.due, tx.date) }))
        .filter(({ off }) => off <= most);
    });
  };
  const takeClosest = (pairs: Pair[]) => {
    for (const { repeat, date, tx } of pairs.sort((a, b) => Number(a.after) - Number(b.after) || a.off - b.off)) if (!taken.has(`${repeat.id}|${date.due}`) && !used.has(tx.id)) match(repeat, date.due, tx);
  };

  const bills = repeats.filter(hasDates);
  for (const repeat of bills) {
    // What you linked by hand comes first, however far from the date.
    const linked = payments.filter((tx) => tx.recurringId === repeat.id);
    // A second one for the same date is the rest of it.
    for (const tx of linked) if (tx.due && duesOf(repeat, tx.due, tx.due).length) match(repeat, tx.due, tx);
    takeClosest(pairsOf(repeat, linked, (due) => cadenceDays(onDay(repeat, due).cadence)));
    for (const tx of linked) if (!used.has(tx.id)) match(repeat, tx.date, tx);
  }
  takeClosest(
    bills.flatMap((repeat) => {
      const terms = [repeat, ...(repeat.earlier ?? [])];
      const candidates = payments.filter((tx) => !tx.recurringId && terms.some((one) => couldPay(repeat, tx, cardOf, one)));
      const isAhead = ({ after, date }: Pair) => after && repeat.merchant === 'card-payment' && date.due >= firstDue(repeat);
      return pairsOf(repeat, candidates, (due) => reachOf(repeat, due)).filter((pair) => couldPay(repeat, pair.tx, cardOf, pair.date) && !isAhead(pair));
    }),
  );
  return matches;
}

export const linkRepeats = (txs: readonly Transaction[], repeats: readonly Recurring[]): Map<Id, Id> =>
  new Map(matchPayments(txs, repeats).map(({ tx, repeatId }) => [tx.id, repeatId]));

/** What the next payment should be. Follows what was really paid since you last set the amount, on the safe side when it varies. */
export function nextAmount(repeat: Pick<Recurring, 'cents' | 'anchor' | 'setOn' | 'merchant' | 'debtId'>, paid: readonly Transaction[]): Cents {
  const since = [...paid].sort(byDate).filter((tx) => tx.date > (repeat.setOn ?? repeat.anchor));
  if (repeat.merchant === 'card-payment' || !since.length) return repeat.cents;
  // You chose what to pay on a debt. The bank may move it a little when the rate changes, but paying extra once changes nothing.
  if (repeat.debtId) return -(since.filter((tx) => isNear(-tx.cents, repeat.cents)).at(-1)?.cents ?? -repeat.cents);
  return Math.max(...since.slice(-3).map((tx) => -tx.cents));
}
