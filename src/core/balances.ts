import type { Account, Id, Recurring, Transaction } from '../data/model';
import { addDays, diffDays, type ISODate } from './dates';
import type { Cents } from './money';
import { occurrences } from './schedule';
import type { DatedMoney } from './weekly';

/** A purchase can take this many days to show up at the bank. */
export const POSTING_DAYS = 5;

/** True when a transaction isn't in the account's last known balance yet. */
export function isAfterBalance(account: Account, tx: Transaction): boolean {
  // Added by hand shortly before the statement ended, and not on it: the bank hasn't posted it yet.
  if (tx.source === 'quick' && account.balanceFrom === 'statement' && tx.date > addDays(account.balanceDate, -POSTING_DAYS)) return true;
  if (tx.date !== account.balanceDate) return tx.date > account.balanceDate;
  // Same day: a statement already holds the whole day. A typed balance holds what was entered before it.
  return account.balanceFrom === 'you' && tx.source !== 'statement' && tx.createdAt > account.balanceAt;
}

export function balanceOf(account: Account, txs: Iterable<Transaction>): Cents {
  let balance = account.balance;
  for (const tx of txs) if (tx.accountId === account.id && isAfterBalance(account, tx)) balance += tx.cents;
  return balance;
}

export interface CardState {
  /** Total owed. Below zero when the card was overpaid. */
  owed: Cents;
  /** Old debt, kept out of safe-to-spend. Only its monthly payment counts. */
  carried: Cents;
  /** New purchases not paid off yet. These count at once. */
  fresh: Cents;
}

interface CardOptions {
  /** Payments, or the part of them, that are the planned monthly bill. */
  plannedPayments?: ReadonlyMap<string, Cents>;
  until?: ISODate;
}

/** Follows a card since its last known balance, keeping old debt and new purchases apart. */
export function cardState(card: Account, txs: Iterable<Transaction>, { plannedPayments, until }: CardOptions = {}): CardState {
  const owed = -card.balance;
  let carried = Math.max(0, Math.min(card.carried ?? owed, owed));
  let fresh = owed - carried;
  const later = [...txs]
    .filter((tx) => tx.accountId === card.id && isAfterBalance(card, tx) && (!until || tx.date <= until))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt));
  for (const tx of later) {
    if (tx.cents < 0 && (tx.merchant === 'interest' || tx.merchant === 'fee')) {
      carried -= tx.cents;
    } else if (tx.cents > 0 && tx.kind === 'transfer') {
      const planned = Math.min(plannedPayments?.get(tx.id) ?? 0, tx.cents, carried);
      const onNew = Math.min(tx.cents - planned, Math.max(0, fresh));
      const onOld = Math.min(tx.cents - planned - onNew, carried - planned);
      carried -= planned + onOld;
      fresh -= tx.cents - planned - onOld;
    } else {
      fresh -= tx.cents;
      // A refund larger than the new purchases was for something older.
      if (fresh < 0 && tx.cents > 0) {
        const older = Math.min(-fresh, carried);
        carried -= older;
        fresh += older;
      }
    }
  }
  return { owed: carried + fresh, carried, fresh };
}

/** Finds which card payments are the monthly bill: the closest one to each due date. */
export function plannedCardPayments(card: Account, txs: Iterable<Transaction>, bill: Recurring | undefined): Map<string, Cents> {
  const planned = new Map<string, Cents>();
  if (!bill) return planned;
  const payments = [...txs].filter((tx) => tx.accountId === card.id && tx.kind === 'transfer' && tx.cents > 0);
  if (!payments.length) return planned;
  const dates = payments.map((tx) => tx.date).sort();
  for (const due of occurrences(bill, addDays(dates[0]!, -15), addDays(dates.at(-1)!, 15))) {
    const near = payments
      .filter((tx) => !planned.has(tx.id) && Math.abs(diffDays(tx.date, due)) <= 15)
      .sort((a, b) => Math.abs(diffDays(a.date, due)) - Math.abs(diffDays(b.date, due)))[0];
    // The minimum changes a little every month. A clearly larger payment is the bill plus something extra.
    if (near) planned.set(near.id, near.cents <= bill.cents * 1.2 ? near.cents : bill.cents);
  }
  return planned;
}

/** What a loan stands at after these payments, oldest first. Interest builds up by the day, so this is an estimate until the next real balance. */
export function loanNow(loan: Account, payments: readonly DatedMoney[]): Cents {
  let owed = -loan.balance;
  let since = loan.balanceDate;
  for (const { date, cents } of payments) {
    const interest = Math.round((owed * (loan.apr ?? 0) * diffDays(since, date)) / 36500);
    owed = Math.max(0, owed + interest - cents);
    since = date;
  }
  return owed === 0 ? 0 : -owed;
}

/** Cash never goes below zero. Spending more than the wallet held means there was cash the app didn't know about. */
export function walletState(wallet: Account, txs: Iterable<Transaction>): { balance: Cents; unknown: DatedMoney[] } {
  let balance = Math.max(0, wallet.balance);
  const unknown: DatedMoney[] = [];
  const later = [...txs]
    .filter((tx) => tx.accountId === wallet.id && isAfterBalance(wallet, tx))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt));
  for (const tx of later) {
    balance += tx.cents;
    if (balance < 0) {
      unknown.push({ date: tx.date, cents: -balance });
      balance = 0;
    }
  }
  return { balance, unknown };
}

/** Pairs money that left one account with the same amount arriving in another, closest days first. */
function pairUp(outs: readonly Transaction[], ins: readonly Transaction[], days: number): Set<Id> {
  const pairs = outs
    .flatMap((out) => ins.map((into) => ({ out, into, off: Math.abs(diffDays(out.date, into.date)) })))
    .filter(({ out, into, off }) => into.cents === -out.cents && into.accountId !== out.accountId && off <= days)
    .sort((a, b) => a.off - b.off);
  const paired = new Set<Id>();
  for (const { out, into } of pairs) if (!paired.has(out.id) && !paired.has(into.id)) paired.add(out.id).add(into.id);
  return paired;
}

/** Money you moved from one of your banks to the other. The banks call it a withdrawal and a deposit. */
export function ownTransfers(accounts: readonly Account[], txs: readonly Transaction[]): Set<Id> {
  const banks = new Set(accounts.filter(({ type }) => type === 'chequing' || type === 'savings').map(({ id }) => id));
  const open = txs.filter((tx) => banks.has(tx.accountId) && tx.categoryBy !== 'you' && tx.source === 'statement');
  return pairUp(
    open.filter((tx) => tx.cents < 0 && ['interac-out', 'transfer-out', 'withdrawal'].includes(tx.merchant)),
    open.filter((tx) => tx.cents > 0 && ['interac-in', 'transfer-in', 'deposit'].includes(tx.merchant)),
    3,
  );
}

/** A card payment shows on two statements that rarely arrive together. Until both are in, this fills in the missing side. */
export function missingSides(accounts: readonly Account[], txs: readonly Transaction[]): Transaction[] {
  const accountOf = new Map(accounts.map((account) => [account.id, account]));
  const cards = accounts.filter(({ type }) => type === 'card');
  const payers = accounts.filter(({ type, spendable }) => spendable && type !== 'cash');
  const onCard = (tx: Transaction) => accountOf.get(tx.accountId)?.type === 'card';
  const payments = txs.filter((tx) => tx.kind === 'transfer' && tx.merchant === 'card-payment' && accountOf.has(tx.accountId));
  const paired = pairUp(payments.filter((tx) => tx.cents < 0 && !onCard(tx)), payments.filter((tx) => tx.cents > 0 && onCard(tx)), 5);
  return payments.flatMap((tx) => {
    if (paired.has(tx.id) || tx.cents > 0 !== onCard(tx)) return [];
    const sameBank = ({ bank }: Account) => bank === accountOf.get(tx.accountId)!.bank;
    // For the bank side any account is better than none: the money did leave. A card has to be the right one.
    const side = onCard(tx) ? (payers.find(sameBank) ?? payers[0]) : cards.find(sameBank);
    if (!side) return [];
    const twin: Transaction = { ...tx, id: `${tx.id}:twin`, accountId: side.id, cents: -tx.cents };
    return isAfterBalance(side, twin) ? [twin] : [];
  });
}

/** "Not tracked" money gets smaller as the real transactions behind it show up. Null when nothing is left of it. */
export function shrinkGap(gap: Transaction, explained: Cents): Transaction | null {
  const left = gap.cents - explained;
  return Math.abs(left) < 100 || left > 0 !== gap.cents > 0 ? null : { ...gap, cents: left };
}
