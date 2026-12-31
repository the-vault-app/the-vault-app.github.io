import type { AlertKind, Recurring, Transaction } from '../data/model';
import { fromBank } from './balances';
import { addDays, diffDays, type ISODate, minDate } from './dates';
import { isOperation } from './merchants';
import { type Cents, sum } from './money';
import type { Summary } from './summary';

export type { AlertKind };

/** Something to tell you once. The key stays the same when a statement replaces a line. */
export type Alert = { key: string } & (
  | { kind: 'twice'; tx: Transaction; txs: Transaction[] }
  | { kind: 'raised'; repeat: Recurring; tx: Transaction; was: Cents; cents: Cents }
  | { kind: 'fee'; tx: Transaction; cents: Cents; year: Cents }
  | { kind: 'big'; tx: Transaction; usual: Cents }
  | { kind: 'fast'; share: number; left: Cents; daysLeft: number }
);

/** In the order they are told. */
export const ALERT_KINDS: readonly AlertKind[] = ['twice', 'raised', 'fast', 'fee', 'big'];

/** A monthly statement brings lines up to this old. */
const OLD_DAYS = 45;
/** "Much bigger than usual" only makes sense while you remember it. */
const FRESH_DAYS = 7;
/** Shops where this happened before do it all the time. */
const pairsIn = (own: readonly Transaction[]) => own.filter((tx, i) => own.slice(i + 1).some((other) => other.cents === tx.cents && Math.abs(diffDays(other.date, tx.date)) <= 1));

const middle = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)]!;

/** What Home should tell you, the most useful first. */
export function alerts({ settings, today, week, txs, links, repeats }: Pick<Summary, 'settings' | 'today' | 'week' | 'txs' | 'links' | 'repeats'>): Alert[] {
  const { said = {}, alertsOff = [] } = settings;
  const found: Alert[] = [];
  const recent = addDays(today, -OLD_DAYS);
  const lines = txs.filter((tx) => fromBank(tx) && tx.kind === 'expense' && !links.has(tx.id));
  const shops = new Map<string, Transaction[]>();
  const wasTold = (start: string) => Object.keys(said).some((key) => key.startsWith(start));
  for (const tx of lines) if (!isOperation(tx.merchant)) shops.set(tx.merchant, [...(shops.get(tx.merchant) ?? []), tx]);

  for (const [merchant, own] of shops) {
    const bought = own.filter(({ cents }) => cents < 0);
    const [tx] = bought;
    if (!tx || tx.date < recent) continue;

    if (!said[`mine|${merchant}`] && !wasTold(`twice|${merchant}|`)) {
      const pairs = pairsIn(bought).filter((pair) => pair.date >= recent);
      const pair = pairs[0];
      const before = pair && pairsIn(bought).some((other) => other.date < (other.cents === pair.cents ? addDays(pair.date, -2) : pair.date));
      if (pair && !before) {
        const near = (other: Transaction, days: number) => other.accountId === pair.accountId && Math.abs(diffDays(other.date, pair.date)) <= days;
        const same = bought.filter((other) => other.cents === pair.cents && near(other, 1));
        // Money back from before the first one was for something else.
        const start = same.map(({ date }) => date).reduce(minDate);
        const back = own.filter((other) => other.cents === -pair.cents && other.date >= start && near(other, 10)).length;
        if (same.length - back > 1) found.push({ kind: 'twice', key: `twice|${merchant}|${pair.date}|${pair.cents}`, tx: pair, txs: same });
      }
    }

    for (const one of bought) {
      if (one.date < addDays(today, -FRESH_DAYS)) break;
      const earlier = bought.filter(({ date }) => date < one.date);
      if (one.goal || earlier.length < 4) continue;
      const usual = -middle(earlier.map(({ cents }) => cents));
      if (-one.cents > Math.max(3 * usual, 5000)) found.push({ kind: 'big', key: `big|${merchant}|${one.date}|${one.cents}`, tx: one, usual });
    }
  }

  for (const { repeat, latest } of repeats) {
    if (!latest || repeat.merchant === 'card-payment' || latest.tx.date < recent) continue;
    const { tx, due, usual } = latest;
    // You set the amount since, or said it was a bill once this was already in.
    if ((repeat.setOn && repeat.setOn >= tx.date) || tx.createdAt < repeat.createdAt) continue;
    if (-tx.cents > usual * 1.05 && -tx.cents - usual > 100) found.push({ kind: 'raised', key: `raised|${repeat.id}|${due}`, repeat, tx, was: usual, cents: -tx.cents });
  }

  // The newest one speaks for those before it on that account.
  const isFee = ({ merchant, cents }: Transaction) => merchant === 'fee' && cents < 0;
  const keyOf = ({ accountId }: Transaction) => `fee|${accountId}`;
  const fee = lines.find((tx) => isFee(tx) && tx.date >= recent && tx.date > (said[keyOf(tx)] ?? ''));
  if (fee) {
    // Those you know as a bill cost you too.
    const year = txs.filter((tx) => isFee(tx) && fromBank(tx) && tx.kind === 'expense' && tx.date.startsWith(fee.date.slice(0, 4)));
    found.push({ kind: 'fee', key: keyOf(fee), tx: fee, cents: -fee.cents, year: -sum(year.map(({ cents }) => cents)) });
  }

  // Once it's all gone, the number itself is red.
  if (week.allowance > 0 && week.over === 0 && week.daysLeft >= 3 && week.spent >= week.allowance * 0.8) {
    found.push({ kind: 'fast', key: `fast|${week.start}`, share: week.spent / week.allowance, left: week.safe, daysLeft: week.daysLeft });
  }

  return found
    .filter(({ kind, key }) => !alertsOff.includes(kind) && (kind === 'fee' || !said[key]))
    .sort((a, b) => ALERT_KINDS.indexOf(a.kind) - ALERT_KINDS.indexOf(b.kind));
}

/** The day to remember for an alert. For a fee, those up to that one were told too. */
export const saidOn = (alert: Alert, today: ISODate): ISODate => (alert.kind === 'fee' ? alert.tx.date : today);
/** What stays: the shops you taught it, the last fee of each account, and the last best run. */
const KEPT = /^(mine\|.*|fee\|.*|best)$/s;
/** Old enough to never come up again. */
export const forgotten = (key: string, day: ISODate, today: ISODate): boolean => !KEPT.test(key) && day < addDays(today, -2 * OLD_DAYS);
