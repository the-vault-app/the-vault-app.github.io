import type { Account, Id, Recurring, Transaction } from '../data/model';
import { addDays, diffDays, type ISODate, maxDate } from './dates';
import { interestFor } from './debt';
import { type Cents, sum } from './money';
import { datesNear, hasDates, payerOn } from './repeats';
import type { DatedMoney } from './weekly';

/** A purchase can take this many days to show up at the bank. */
export const POSTING_DAYS = 5;

/** The bank printed this line, on a statement or in a download. */
export const fromBank = ({ source }: Transaction): boolean => source === 'statement' || source === 'download';

/** Cash you spend was taken from a machine at most this long before. */
const CASH_DAYS = 14;

/** True when a transaction isn't in the account's last known balance yet. */
export function isAfterBalance(account: Account, tx: Transaction): boolean {
  // Added by hand, or seen in a download, shortly before the statement ended, and not on it: the bank hadn't posted it yet.
  const early = tx.source === 'quick' ? account.balanceFrom !== 'you' : tx.source === 'download' && account.balanceFrom === 'statement';
  if (early && tx.date > addDays(account.balanceDate, -POSTING_DAYS)) return true;
  if (tx.date !== account.balanceDate) return tx.date > account.balanceDate;
  // Same day: the bank's own balance already holds the whole day. A typed one holds what was entered before it.
  return account.balanceFrom === 'you' && (!fromBank(tx) || !!tx.typed) && tx.createdAt > account.balanceAt;
}

export function balanceOf(account: Account, txs: Iterable<Transaction>): Cents {
  let balance = account.balance;
  for (const tx of txs) if (tx.accountId === account.id && isAfterBalance(account, tx)) balance += tx.cents;
  return balance;
}

/** The part of a purchase that a goal paid. */
export const paidByGoal = ({ goal, cents }: Transaction): Cents => (goal && !goal.with && cents < 0 ? Math.max(0, Math.min(sum(goal.parts.map((part) => part.cents)), -cents)) : 0);

/** How far a bank line is from money you moved for a goal. You may say it any day of that week. */
const daysOff = (move: Transaction, line: Transaction): number => (move.since && line.date >= move.since && line.date <= move.date ? 0 : Math.abs(diffDays(move.date, line.date)));

/** Money you moved for a goal is typed once. This is its other side, unless a statement of that account shows it already. */
export function goalSides(accounts: readonly Account[], txs: readonly Transaction[]): Transaction[] {
  const taken = new Set<Id>();
  return txs.flatMap((tx) => {
    const other = accounts.find(({ id }) => id === tx.goal?.with);
    if (!other) return [];
    const real = txs.find((one) => one.accountId === other.id && fromBank(one) && one.cents === -tx.cents && !taken.has(one.id) && daysOff(tx, one) <= POSTING_DAYS);
    if (real) taken.add(real.id);
    return real ? [] : [{ ...tx, id: `${tx.id}:kept`, accountId: other.id, cents: -tx.cents, source: 'quick' as const }];
  });
}

export interface CardState {
  /** Total owed. Below zero when the card was overpaid. */
  owed: Cents;
  /** Old debt, kept out of safe-to-spend. Only its monthly payment counts. Below zero when its interest was paid before the bank added it. */
  carried: Cents;
  /** New purchases not paid off yet. These count at once. */
  fresh: Cents;
}

interface CardOptions {
  /** Payments, or the part of them, that are the planned monthly bill. */
  plannedPayments?: ReadonlyMap<string, Cents>;
  until?: ISODate;
}

/** A debt as interest sees it. */
export interface Accrued {
  /** What interest is counted on. For a card, the old debt and the interest it owed at the last payment. */
  bearing: Cents;
  /** Interest that built up on it by `since`. */
  accrued: number;
  since: ISODate;
}

/** Follows a card since its last known balance, keeping old debt and new purchases apart. */
export function cardState(card: Account, txs: Iterable<Transaction>, options?: CardOptions): CardState {
  const { owed, carried, fresh } = followCard(card, txs, options);
  return { owed, carried, fresh };
}

export function followCard(card: Account, txs: Iterable<Transaction>, { plannedPayments, until }: CardOptions = {}): CardState & Accrued {
  const owed = -card.balance;
  let carried = Math.max(0, Math.min(card.carried ?? owed, owed));
  let fresh = owed - carried;
  // Interest shows up once a month. Until then it's followed apart: what was owed at the last payment, and what came after.
  let unposted = 0;
  let accrued = 0;
  let since = card.balanceDate;
  const later = [...txs]
    .filter((tx) => tx.accountId === card.id && isAfterBalance(card, tx) && (!until || tx.date <= until))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt));
  for (const tx of later) {
    accrued += interestFor(carried + unposted, card.apr, Math.max(0, diffDays(since, tx.date)));
    since = maxDate(since, tx.date);
    if (tx.cents < 0 && (tx.merchant === 'interest' || tx.merchant === 'fee')) {
      carried -= tx.cents;
      if (tx.merchant === 'interest') unposted = accrued = 0;
    } else if (tx.cents > 0 && tx.kind === 'transfer') {
      const planned = Math.max(0, Math.min(plannedPayments?.get(tx.id) ?? 0, tx.cents, carried + unposted + Math.round(accrued)));
      if (planned) {
        unposted += Math.round(accrued);
        accrued = 0;
      }
      const onNew = Math.min(tx.cents - planned, Math.max(0, fresh));
      const onOld = Math.max(0, Math.min(tx.cents - planned - onNew, carried - planned));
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
  return { owed: carried + fresh, carried, fresh, bearing: Math.max(0, carried + unposted), accrued, since };
}

/** What a loan stands at after these payments, oldest first. Interest builds up by the day, so this is an estimate until the next real balance. */
export function loanNow(loan: Account, payments: readonly DatedMoney[]): Cents {
  const { owed } = followLoan(loan, payments);
  return owed === 0 ? 0 : -owed;
}

export function followLoan(loan: Account, payments: readonly DatedMoney[]): { owed: Cents } & Accrued {
  let owed = 0 - loan.balance;
  let since = loan.balanceDate;
  for (const { date, cents } of payments) {
    owed = Math.max(0, owed + Math.round(interestFor(owed, loan.apr, diffDays(since, date))) - cents);
    since = date;
  }
  return { owed, bearing: owed, accrued: 0, since };
}

/** Cash the app didn't know about, the purchase that showed it, and how much of that a goal paid. */
export interface UnknownCash extends DatedMoney {
  tx: Transaction;
  byGoal: Cents;
}

/**
 * That cash came out of a bank account, and the goal's money with it. It's held back until the balances show it.
 * When something is "not tracked" on those days, this is what it was. When nothing is missing anywhere, you had it on you.
 */
export function goalCash(unknown: readonly UnknownCash[], accounts: readonly Account[], txs: readonly Transaction[]): { unseen: Cents; named: Map<Id, Cents> } {
  const banks = new Map(accounts.filter(({ spendable, type }) => spendable && type !== 'cash').map((account) => [account.id, account]));
  const gaps = txs.filter((tx) => tx.source === 'adjustment' && tx.kind !== 'transfer' && tx.cents < 0 && banks.has(tx.accountId));
  const named = new Map<Id, Cents>();
  let unseen = 0;
  for (const { tx, byGoal } of unknown) {
    let left = byGoal;
    for (const gap of gaps) {
      if ((gap.since ?? gap.date) > tx.date || gapEnd(gap, banks.get(gap.accountId)!) < tx.date) continue;
      const before = named.get(gap.id) ?? 0;
      const part = Math.min(left, -gap.cents - before);
      if (part) named.set(gap.id, before + part);
      left -= part;
    }
    if ([...banks.values()].some((account) => isAfterBalance(account, tx))) unseen += left;
  }
  return { unseen, named };
}

/** Cash never goes below zero. Spending more than the wallet held means there was cash the app didn't know about. */
export function walletState(wallet: Account, txs: readonly Transaction[]): { balance: Cents; unknown: UnknownCash[] } {
  let balance = Math.max(0, wallet.balance);
  // Typing what is in your wallet doesn't tell where that money came from.
  const unknown = txs
    .filter((tx) => tx.accountId === wallet.id && tx.unseen && !isAfterBalance(wallet, tx))
    .map((tx): UnknownCash => ({ tx, date: tx.date, cents: tx.unseen!, byGoal: Math.min(tx.unseen!, paidByGoal(tx)) }));
  // It started empty, so what you took out just before is where that money came from.
  const before = balance ? [] : txs.filter((tx) => tx.merchant === 'cash-out' && tx.cents < 0 && tx.accountId !== wallet.id && tx.date <= wallet.balanceDate).map(({ date, cents }) => ({ date, left: -cents }));
  const tookOut = (date: ISODate, cents: Cents): Cents => {
    let missing = cents;
    for (const one of before) {
      if (one.date < addDays(date, -CASH_DAYS)) continue;
      const part = Math.min(one.left, missing);
      one.left -= part;
      missing -= part;
    }
    return cents - missing;
  };
  const later = txs
    .filter((tx) => tx.accountId === wallet.id && isAfterBalance(wallet, tx))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt - b.createdAt));
  for (const tx of later) {
    balance += tx.cents;
    if (balance < 0) {
      const cents = -balance - tookOut(tx.date, -balance);
      if (cents) unknown.push({ tx, date: tx.date, cents, byGoal: Math.min(cents, paidByGoal(tx)) });
      balance = 0;
    }
  }
  return { balance, unknown };
}

/** Pairs money that left one account with the same amount arriving in another, closest days first. */
function pairUp(outs: readonly Transaction[], ins: readonly Transaction[], days: number, same = (out: Transaction, into: Transaction) => into.cents === -out.cents): Map<Id, Transaction> {
  const pairs = outs
    .flatMap((out) => ins.map((into) => ({ out, into, off: out.goal ? daysOff(out, into) : daysOff(into, out) })))
    .filter(({ out, into, off }) => off <= days && into.accountId !== out.accountId && same(out, into))
    .sort((a, b) => a.off - b.off);
  const paired = new Map<Id, Transaction>();
  const taken = new Set<Id>();
  for (const { out, into } of pairs) {
    if (paired.has(out.id) || taken.has(into.id)) continue;
    paired.set(out.id, into);
    taken.add(into.id);
  }
  return paired;
}

/** Money you moved from one of your banks to the other. The banks call it a withdrawal and a deposit. */
export function ownTransfers(accounts: readonly Account[], txs: readonly Transaction[]): Set<Id> {
  const banks = new Set(accounts.filter(({ type }) => type === 'chequing' || type === 'savings').map(({ id }) => id));
  const open = txs.filter((tx) => banks.has(tx.accountId) && (tx.goal?.with || (tx.categoryBy !== 'you' && fromBank(tx))));
  const pairs = pairUp(
    open.filter((tx) => tx.cents < 0 && ['interac-out', 'transfer-out', 'withdrawal'].includes(tx.merchant)),
    open.filter((tx) => tx.cents > 0 && ['interac-in', 'transfer-in', 'deposit'].includes(tx.merchant)),
    3,
  );
  return new Set([...pairs].flatMap(([out, into]) => [out, into.id]));
}

/**
 * A card payment shows on two statements that rarely arrive together. Until both are in, this fills in the missing side.
 * Also says, for each payment on the bank side, which one it is on the card.
 */
export function missingSides(accounts: readonly Account[], txs: readonly Transaction[], repeats: readonly Recurring[] = []): { twins: Transaction[]; cardSide: Map<Id, Transaction> } {
  const accountOf = new Map(accounts.map((account) => [account.id, account]));
  const cards = accounts.filter(({ type }) => type === 'card');
  const payers = accounts.filter(({ type, spendable }) => spendable && type !== 'cash');
  const onCard = (tx: Transaction) => accountOf.get(tx.accountId)?.type === 'card';
  const payments = txs.filter((tx) => tx.kind === 'transfer' && tx.merchant === 'card-payment' && accountOf.has(tx.accountId));
  const outs = payments.filter((tx) => tx.cents < 0 && !onCard(tx));
  const ins = payments.filter((tx) => tx.cents > 0 && onCard(tx));
  // A payment you said was for one card isn't the same amount arriving on another.
  const debtOf = new Map(repeats.map(({ id, debtId }) => [id, debtId]));
  const meant = (out: Transaction) => debtOf.get(out.recurringId ?? '');
  const paired = pairUp(outs, ins, 5, (out, into) => into.cents === -out.cents && (meant(out) ?? into.accountId) === into.accountId);
  // You typed this one yourself, so the card's own line can be a little off.
  const typed = outs.filter((tx) => tx.source === 'quick' && !paired.has(tx.id));
  const taken = new Set([...paired.values()].map(({ id }) => id));
  const near = (out: Transaction, into: Transaction) =>
    Math.abs(into.cents + out.cents) <= Math.max(100, into.cents * 0.15) && meant(out) === into.accountId;
  for (const [id, into] of pairUp(typed, ins.filter((tx) => !taken.has(tx.id)), 5, near)) paired.set(id, into);
  const twins: Transaction[] = [];
  const cardSide = new Map(paired);
  const found = new Set([...paired.keys(), ...[...paired.values()].map(({ id }) => id)]);
  for (const tx of payments) {
    if (found.has(tx.id) || tx.cents > 0 !== onCard(tx)) continue;
    const sameBank = ({ bank }: Account) => bank === accountOf.get(tx.accountId)!.bank;
    const twin = (accountId: Id): Transaction => ({ ...tx, id: `${tx.id}:twin`, accountId, cents: -tx.cents });
    if (onCard(tx)) {
      // Any account is better than none: the money did leave. Without one it still proves the payment.
      const plan = repeats.find((repeat) => repeat.debtId === tx.accountId && hasDates(repeat));
      const planned = plan && payerOn(plan, tx.date);
      const bankSide = twin((payers.find(({ id }) => id === planned) ?? payers.find(sameBank) ?? payers[0])?.id ?? '');
      twins.push(bankSide);
      cardSide.set(bankSide.id, tx);
    } else {
      const card = cardPaidBy(tx, cards, cards.filter(sameBank), repeats);
      if (!card) continue;
      const side = twin(card.id);
      twins.push(side);
      cardSide.set(tx.id, side);
    }
  }
  return { twins, cardSide };
}

/** Which card a payment went to: the one you linked it to, otherwise the one whose bill it looks like the most. */
function cardPaidBy(tx: Transaction, cards: readonly Account[], sameBank: readonly Account[], repeats: readonly Recurring[]): Account | undefined {
  const linked = tx.recurringId && repeats.find(({ id }) => id === tx.recurringId)?.debtId;
  const known = cards.find(({ id }) => id === linked);
  if (known || sameBank.length < 2) return known ?? sameBank[0];
  const rank = (card: Account): number[] => {
    const bill = repeats.find((repeat) => repeat.debtId === card.id && hasDates(repeat));
    const near = bill && datesNear(bill, tx.date, 20).map(({ due, cents }) => ({ off: Math.abs(diffDays(due, tx.date)), exact: cents === -tx.cents }));
    return [near?.some(({ exact }) => exact) ? 0 : 1, Math.min(99, ...(near ?? []).map(({ off }) => off)), card.balance < 0 ? 0 : 1];
  };
  const ranked = sameBank.map((card) => ({ card, at: rank(card) }));
  return ranked.sort((a, b) => a.at[0]! - b.at[0]! || a.at[1]! - b.at[1]! || a.at[2]! - b.at[2]!)[0]!.card;
}

/** The last day a "not tracked" amount covers. Saved by an older version it doesn't say, but the newest one goes until the balance. */
export const gapEnd = (gap: Transaction, account: Account): ISODate => gap.until ?? (gap.createdAt === account.balanceAt ? account.balanceDate : gap.date);

/** "Not tracked" money gets smaller as the real transactions behind it show up. Null when nothing is left of it. */
export function shrinkGap(gap: Transaction, explained: Cents): Transaction | null {
  const left = gap.cents - explained;
  return Math.abs(left) < 100 || left > 0 !== gap.cents > 0 ? null : { ...gap, cents: left };
}
