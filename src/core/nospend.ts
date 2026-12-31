import type { Id, Transaction, VaultData } from '../data/model';
import type { BuiltinCategory } from './categories';
import { addDays, type ISODate, minDate } from './dates';
import { knownSpans, type Span } from './pace';
import type { Summary } from './summary';

/** What you go without, until you pick others. */
export const START_WITH: readonly BuiltinCategory[] = ['eating', 'fun', 'shopping', 'alcohol'];

/** quiet: nothing was bought. spent: something was. open: nobody knows yet. ahead: still to come. */
export type DayState = 'quiet' | 'spent' | 'open' | 'ahead';

export interface NoSpend {
  week: { date: ISODate; state: DayState }[];
  /** Days in a row up to the last one that is known, and the day they started. */
  run: number;
  since: ISODate | null;
  best: number;
  /** The best one before, when this one is longer even without the days the bank can still add to. */
  beats: number | null;
  /** Those of the last seven days you can still answer for. */
  unknown: ISODate[];
}

/** An account you haven't bought with for this long has nothing to tell. Counted from its last purchase, so waiting never makes a day known. */
const USED_DAYS = 60;
/** A card for two days would be flattery. */
const WORTH_SAYING = 3;

/** Null while it's turned off. */
export function noSpendOf(data: VaultData, { settings, today, week, txs, links, accounts }: Pick<Summary, 'settings' | 'today' | 'week' | 'txs' | 'links' | 'accounts'>): NoSpend | null {
  const { noSpend } = settings;
  if (!noSpend) return null;
  const purses = new Set(accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => account.id));
  const bought = txs.filter((tx) => tx.kind === 'expense' && purses.has(tx.accountId) && !links.has(tx.id));

  // What one shop took and gave back on the same day is nothing.
  const totals = new Map<string, number>();
  const picked = (tx: Transaction) => tx.source !== 'adjustment' && noSpend.categories.includes(tx.categoryId);
  for (const tx of bought) if (picked(tx)) totals.set(`${tx.date}|${tx.merchant}`, (totals.get(`${tx.date}|${tx.merchant}`) ?? 0) + tx.cents);
  const spent = new Set([...totals].filter(([, cents]) => cents < 0).map(([key]) => key.slice(0, 10)));

  // The bank has to have told about every account you buy with. Cash is only what you type.
  const read = new Map<Id, Span[]>();
  for (const { accountId, from, to, download } of data.import.values()) {
    // A file you took at noon doesn't know the evening.
    read.set(accountId, [...(read.get(accountId) ?? []), { from, to: download ? addDays(to, -1) : to }]);
  }
  const until = new Map<Id, ISODate>();
  for (const { accountId, date } of bought) if (date > (until.get(accountId) ?? '')) until.set(accountId, date);
  const banks = accounts.filter(({ account }) => until.has(account.id) && account.type !== 'cash').map(({ account }) => ({ id: account.id, until: addDays(until.get(account.id)!, USED_DAYS) }));
  const said = new Set(noSpend.quiet);
  const settled = new Map(banks.map(({ id }) => [id, knownSpans(id, data.import.values(), [])]));
  const covers = (spans: Map<Id, Span[]>, date: ISODate) => {
    if (date >= today || said.has(date)) return date < today;
    const asked = banks.filter((bank) => date <= bank.until);
    return asked.length > 0 && asked.every(({ id }) => spans.get(id)?.some((span) => span.from <= date && date <= span.to));
  };
  const isKnown = (date: ISODate) => covers(read, date);
  const stateOf = (date: ISODate): DayState => (date > today ? 'ahead' : spent.has(date) ? 'spent' : isKnown(date) ? 'quiet' : 'open');

  let [run, best, before, sure] = [0, 0, 0, 0];
  let since: ISODate | null = null;
  let isOpen = false;
  const first = [...[...read.values()].flat().map(({ from }) => from), ...said].reduce(minDate, today);
  for (let date = first; date <= today; date = addDays(date, 1)) {
    const state = stateOf(date);
    // Not known yet: the days before it still stand, as long as none after it is known.
    if (state === 'open') {
      isOpen = true;
      continue;
    }
    if (state === 'spent' || isOpen) {
      before = Math.max(before, run);
      run = sure = 0;
      since = null;
    }
    isOpen = false;
    if (state === 'quiet') {
      since ??= date;
      best = Math.max(best, ++run);
      if (covers(settled, date)) sure++;
    }
  }
  return {
    week: Array.from({ length: 7 }, (_, i) => addDays(week.start, i)).map((date) => ({ date, state: stateOf(date) })),
    run,
    since,
    best,
    beats: sure >= WORTH_SAYING && before > 0 && sure > before ? before : null,
    unknown: Array.from({ length: 7 }, (_, i) => addDays(today, i - 7)).filter((date) => stateOf(date) === 'open'),
  };
}
