import type { Account, EarlierTerms, Id, ImportBatch, Recurring, Transaction } from '../data/model';
import { missingSides } from './balances';
import { addDays, type ISODate, maxDate } from './dates';
import type { Cents } from './money';
import { knownSpans } from './pace';
import { duesOf, firstDue, matchPayments, nextAmount, onDay, type PaymentMatch } from './repeats';

/** Payments due on a weekend or holiday show up a few days later. */
export const LATE_DAYS = 3;

/** One date of a bill, and what happened to it. */
export interface Bill {
  repeat: Recurring;
  due: ISODate;
  cents: Cents;
  /**
   * paid: a transaction proves it.
   * assumed: its day has passed, so it counts as paid until a statement says otherwise.
   * late: you said it isn't out yet, so it is still to be paid.
   * missing: the statement for that day doesn't have it. It brings no debt down.
   * due: still to come.
   */
  status: 'paid' | 'assumed' | 'late' | 'missing' | 'due';
  /** The bank's minimum, which shrinks with the debt. */
  shrinks?: boolean;
  tx?: Transaction;
}

export interface Payments {
  /** Every transaction, with the missing side of each card payment filled in. */
  known: Transaction[];
  matches: PaymentMatch[];
  /** The part of each payment on a card that is the planned monthly one. The rest covers new purchases first. */
  planned: ReadonlyMap<Id, Cents>;
  /** The date each payment was for, on both sides of it. */
  dueOf: ReadonlyMap<Id, ISODate>;
}

/** Finds the payments of every bill once, so every account and every screen agrees on them. */
export function findPayments(accounts: readonly Account[], txs: readonly Transaction[], repeats: readonly Recurring[]): Payments {
  const { twins, cardSide } = missingSides(accounts, txs, repeats);
  const known = [...txs, ...twins];
  const matches = matchPayments(known, repeats, new Map([...cardSide].map(([id, tx]) => [id, tx.accountId])));
  const planned = new Map<Id, Cents>();
  const dueOf = new Map<Id, ISODate>();
  const byId = new Map(repeats.map((repeat) => [repeat.id, repeat]));
  for (const { repeatId, due, tx } of matches) {
    const side = cardSide.get(tx.id);
    for (const { id } of [tx, ...(side ? [side] : [])]) dueOf.set(id, due);
    const repeat = byId.get(repeatId)!;
    // Before the first date there was no plan yet.
    if (!side || side.accountId !== repeat.debtId || due < firstDue(repeat)) continue;
    const { cents, from } = duesOf(repeat, due, due)[0] ?? repeat;
    // The minimum changes a little every month. An amount you chose is exact, and so is what you said yourself: anything more is on top.
    planned.set(side.id, Math.min(side.cents, tx.planned ?? (from === 'statement' && side.cents <= cents * 1.2 ? side.cents : cents)));
  }
  return { known, matches, planned, dueOf };
}

/** Where a bill is paid from. Nothing said: your main account. */
export type PaidFrom = Partial<Pick<EarlierTerms, 'accountId' | 'gone'>>;

interface BookInput {
  accounts: readonly Account[];
  /** Bills that count, or did until you stopped them. */
  repeats: readonly Recurring[];
  matches: readonly PaymentMatch[];
  batches: Iterable<ImportBatch>;
  payerOf: (terms: PaidFrom) => Account | undefined;
  today: ISODate;
}

export interface Book {
  paidOn: (repeat: Recurring, due: ISODate) => Transaction | undefined;
  /** What the next payment should be, or the one of a date. A date only knows what was paid for the ones before it. */
  amountOf: (repeat: Recurring, due?: ISODate) => Cents;
  /** The bills of these days up to today, oldest first. */
  past: (repeat: Recurring, from: ISODate, to?: ISODate) => Bill[];
  /** What happened on a date that no payment was seen for. */
  statusOf: (repeat: Recurring, due: ISODate) => Bill['status'];
  /** The day an assumed payment counts from: never before a balance that didn't hold it yet. */
  countsFrom: (bill: Bill) => ISODate;
}

/** Says for every date of every bill whether it was paid, and where that shows. */
export function paymentBook({ accounts, repeats, matches, batches, payerOf, today }: BookInput): Book {
  const imports = [...batches];
  const read = new Map(accounts.map(({ id }) => [id, knownSpans(id, imports, [])]));
  const typeOf = new Map(accounts.map(({ id, type }) => [id, type]));
  const paid = new Map(matches.map(({ repeatId, due, tx }) => [`${repeatId}|${due}`, tx]));
  const amounts = new Map(
    repeats.map((repeat) => {
      const own = matches.filter(({ repeatId }) => repeatId === repeat.id);
      return [repeat.id, { own, last: own.map(({ due }) => due).reduce(maxDate, ''), next: nextAmount(repeat, own.map(({ tx }) => tx)) }] as const;
    }),
  );

  const paidOn = (repeat: Recurring, due: ISODate) => paid.get(`${repeat.id}|${due}`);
  const amountOf = (repeat: Recurring, due = '9999') => {
    const { own, last, next } = amounts.get(repeat.id)!;
    const terms = onDay(repeat, due);
    if (due > last && terms === repeat) return next;
    return nextAmount({ ...repeat, cents: terms.cents, anchor: terms.anchor, setOn: terms.setOn }, own.filter((match) => match.due < due).map(({ tx }) => tx));
  };
  const covered = (accountId: Id | undefined, due: ISODate) => !!accountId && !!read.get(accountId)?.some((span) => span.from <= due && addDays(due, LATE_DAYS) <= span.to);
  const waits = (repeat: Recurring, due: ISODate) => waitingIn(payerOf(onDay(repeat, due))).includes(`${repeat.id}|${due}`);

  const statusOf = (repeat: Recurring, due: ISODate): Bill['status'] => {
    const payer = payerOf(onDay(repeat, due));
    if (payer && waits(repeat, due)) return today <= addDays(payer.balanceDate, LATE_DAYS) ? 'late' : 'assumed';
    // Loans have no statements. A card has, and the payment should be on that one too.
    if (covered(payer?.id, due) || (repeat.debtId && typeOf.get(repeat.debtId) === 'card' && covered(repeat.debtId, due))) return 'missing';
    return 'assumed';
  };

  return {
    paidOn,
    statusOf,
    amountOf,
    past: (repeat, from, to = today) =>
      duesOf(repeat, maxDate(from, firstDue(repeat)), to < today ? to : today).flatMap(({ due, shrinks }): Bill[] => {
        const tx = paidOn(repeat, due);
        const { stopped } = onDay(repeat, due);
        if (!tx && stopped && due > stopped) return [];
        return [tx ? { repeat, due, cents: -tx.cents, status: 'paid', tx } : { repeat, due, cents: amountOf(repeat, due), status: statusOf(repeat, due), shrinks }];
      }),
    countsFrom: ({ repeat, due }) => {
      const payer = payerOf(onDay(repeat, due));
      const out = repeat.settled?.find((one) => one.due === due && one.date)?.date;
      if (out || !payer) return out ?? due;
      const lastDays = payer.balanceFrom === 'statement' && due > addDays(payer.balanceDate, -LATE_DAYS);
      return lastDays || waits(repeat, due) ? maxDate(due, addDays(payer.balanceDate, 1)) : due;
    },
  };
}

/** Bills you said weren't out yet when you typed the balance, as `repeat|date`. A statement since then knows better. */
export const waitingIn = (payer: Account | undefined): readonly string[] => (payer?.balanceFrom === 'you' ? (payer.pending ?? []) : []);

/** Where a bill is paid from: the account it names, otherwise your main one. `accounts` in the order you see them. */
export const payerIn = (accounts: readonly Account[]) => {
  const main = accounts.find(({ type, spendable }) => spendable && type !== 'cash') ?? accounts.find(({ spendable }) => spendable);
  return ({ accountId, gone }: PaidFrom): Account | undefined => accounts.find(({ id }) => id === accountId) ?? (gone ? undefined : main);
};

/** The accounts still in use, in the order you see them. */
export const openAccounts = (accounts: Iterable<Account>): Account[] => [...accounts].filter(({ closed }) => !closed).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
