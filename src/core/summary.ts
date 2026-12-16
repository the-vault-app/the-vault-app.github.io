import type { Account, Id, Recurring, Settings, Transaction, VaultData } from '../data/model';
import { balanceOf, type CardState, cardState, isAfterBalance, loanNow, missingSides, ownTransfers, plannedCardPayments, walletState } from './balances';
import { type BudgetStatus, budgetStatus } from './budgets';
import { addDays, diffDays, type ISODate, maxDate, weekEndOf, weekStartOf } from './dates';
import { isOperation } from './merchants';
import { type Cents, sum } from './money';
import { knownSpans, type Lasts, moneyLasts, type Pace, weeklyPace } from './pace';
import { findRepeats, matchPayments, nextAmount, type RepeatSuggestion } from './repeats';
import { cadenceDays, nextOccurrence, occurrences, perWeek, yearlyTotal } from './schedule';
import { freshSettings } from './settings';
import { type DatedMoney, planWeek, type WeekPlan } from './weekly';

export interface AccountView {
  account: Account;
  /** Today's balance: the last known one, everything since, and the bills that should have gone out. */
  balance: Cents;
  estimated: boolean;
  card?: CardState;
  /** Days since you or a statement last confirmed it. */
  age: number;
}

export interface Bill {
  repeat: Recurring;
  due: ISODate;
  cents: Cents;
  /** assumed: its day has passed, so it counts as paid until a statement says otherwise. */
  status: 'paid' | 'assumed' | 'due';
  tx?: Transaction;
}

export interface RepeatView {
  repeat: Recurring;
  /** What the next payment should be. */
  cents: Cents;
  next: ISODate;
  yearly: Cents;
  lastPaid: Transaction | null;
  /** It should have been on your statements since this day, but wasn't. */
  missingSince: ISODate | null;
}

export interface Summary {
  today: ISODate;
  settings: Settings;
  accounts: AccountView[];
  /** Newest first. Moves between your own accounts are marked as such. */
  txs: Transaction[];
  /** Which payment belongs to which bill. */
  links: ReadonlyMap<Id, Id>;
  /** Payments that should have gone out since the last known balances, filled in. Their id is `repeat|date|account`. */
  assumed: Transaction[];
  /** This week's bills and the ones after, by date, until the plan ends. */
  bills: Bill[];
  repeats: RepeatView[];
  suggestions: RepeatSuggestion[];
  money: { accounts: Cents; newOnCards: Cents; cushion: Cents; available: Cents; tfsa: Cents; owed: Cents };
  week: WeekPlan;
  /** Last day of the plan. */
  until: ISODate;
  /** Pay doesn't even cover the bills, so the number shares out what you have. */
  payTooLow: boolean;
  /** A payday that came with no sign of the money. */
  payday: { date: ISODate; cents: Cents; typedAfter: boolean } | null;
  pace: Pace | null;
  lasts: Lasts | null;
  lastsWithTfsa: Lasts | null;
  budgets: BudgetStatus[];
  /** What a normal month costs in a category. Null without enough history. */
  usualMonth: (categoryId: Id) => Cents | null;
}

/** Never plan for less than this, or the number would jump as the target date comes close. */
const LEAST_WEEKS = 4;
const PAY_WEEKS = 12;
const FAR = 104 * 7;
/** Payments due on a weekend or holiday show up a few days later. */
const LATE_DAYS = 3;

const newestFirst = (a: Transaction, b: Transaction) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt);
const out = (txs: readonly Transaction[]): Cents => -sum(txs.map((tx) => tx.cents));

export function summarize(data: VaultData, today: ISODate): Summary {
  const settings = data.settings.get('settings') ?? freshSettings(today);
  const accounts = [...data.account.values()].filter((account) => !account.closed).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  const accountOf = new Map(accounts.map((account) => [account.id, account]));
  const main = accounts.find(({ type, spendable }) => spendable && type !== 'cash') ?? accounts.find(({ spendable }) => spendable);
  const weekStart = weekStartOf(today, settings.weekStartsOn);
  const thisWeekEnd = addDays(weekStart, 6);

  // --- What happened ---------------------------------------------------------
  const stored = [...data.transaction.values()];
  const moved = ownTransfers(accounts, stored);
  const txs = stored
    .map((tx): Transaction => (moved.has(tx.id) ? { ...tx, kind: 'transfer', merchant: tx.cents < 0 ? 'transfer-out' : 'transfer-in', unsure: undefined } : tx))
    .sort(newestFirst);
  const known = [...txs, ...missingSides(accounts, txs)];

  // --- Bills -----------------------------------------------------------------
  const repeats = [...data.recurring.values()].filter((repeat) => repeat.status === 'confirmed');
  const matches = matchPayments(known, repeats);
  const links = new Map(matches.map(({ tx, repeatId }) => [tx.id, repeatId]));
  const matchesOf = new Map(repeats.map(({ id }) => [id, matches.filter((match) => match.repeatId === id)]));
  const paidOn = (repeat: Recurring, due: ISODate) => matchesOf.get(repeat.id)!.find((match) => match.due === due)?.tx;
  const amounts = new Map(repeats.map((repeat) => [repeat.id, nextAmount(repeat, matchesOf.get(repeat.id)!.map(({ tx }) => tx))]));
  const amountOf = (repeat: Recurring) => amounts.get(repeat.id)!;
  const payerOf = (repeat: Recurring) => (repeat.accountId && accountOf.get(repeat.accountId)) || main;

  // Bills whose day has passed count as paid, until a statement or a new balance says otherwise.
  const assumed: Transaction[] = [];
  const assume = (repeat: Recurring, account: Account, due: ISODate, cents: Cents) =>
    assumed.push({
      id: `${repeat.id}|${due}|${account.id}`,
      accountId: account.id,
      date: maxDate(due, addDays(account.balanceDate, 1)),
      cents,
      kind: repeat.debtId && accountOf.get(repeat.debtId)?.type === 'card' ? 'transfer' : 'expense',
      name: repeat.name,
      merchant: repeat.merchant ?? 'bill',
      categoryId: repeat.categoryId,
      categoryBy: 'auto',
      source: 'statement',
      createdAt: 0,
    });
  for (const repeat of repeats) {
    const payer = payerOf(repeat);
    if (payer) {
      const late = payer.balanceFrom === 'statement' ? LATE_DAYS : 0;
      const since = maxDate(repeat.anchor, addDays(payer.balanceDate, 1 - late));
      const held = (payer.pending ?? []).filter((key) => key.startsWith(`${repeat.id}|`)).map((key) => key.slice(repeat.id.length + 1));
      for (const due of new Set([...held, ...occurrences(repeat, since, today)])) if (!paidOn(repeat, due)) assume(repeat, payer, due, -amountOf(repeat));
    }
    const card = repeat.debtId ? accountOf.get(repeat.debtId) : undefined;
    if (card?.type === 'card') {
      for (const due of occurrences(repeat, maxDate(repeat.anchor, addDays(card.balanceDate, 1)), today)) if (!paidOn(repeat, due)) assume(repeat, card, due, amountOf(repeat));
    }
  }
  const all = [...known, ...assumed];

  // --- Balances today --------------------------------------------------------
  const billFor = (account: Account) => repeats.find((repeat) => repeat.debtId === account.id);
  const loanPayments = (loan: Account): DatedMoney[] => {
    const bill = billFor(loan);
    if (!bill) return [];
    const paid = matchesOf.get(bill.id)!.filter(({ tx }) => tx.date > loan.balanceDate).map(({ tx }) => ({ date: tx.date, cents: -tx.cents }));
    const expected = occurrences(bill, maxDate(bill.anchor, addDays(loan.balanceDate, 1)), today).filter((due) => !paidOn(bill, due));
    return [...paid, ...expected.map((date) => ({ date, cents: amountOf(bill) }))].sort((a, b) => (a.date < b.date ? -1 : 1));
  };
  const wallets = new Map(accounts.filter(({ type }) => type === 'cash').map((account) => [account.id, walletState(account, all)]));
  const views = accounts.map((account): AccountView => {
    const age = diffDays(account.balanceDate, today);
    if (account.type === 'loan') {
      const payments = loanPayments(account);
      return { account, balance: loanNow(account, payments), estimated: payments.length > 0, age };
    }
    const estimated = all.some((tx) => tx.accountId === account.id && isAfterBalance(account, tx));
    if (account.type === 'card') {
      const card = cardState(account, all, { plannedPayments: plannedCardPayments(account, all, billFor(account)) });
      return { account, balance: -card.owed, estimated, card, age };
    }
    return { account, balance: wallets.get(account.id)?.balance ?? balanceOf(account, all), estimated, age };
  });
  const inAccounts = sum(views.filter(({ account }) => account.spendable).map(({ balance }) => balance));
  const newOnCards = sum(views.map(({ card }) => card?.fresh ?? 0));
  const money = {
    accounts: inAccounts,
    newOnCards,
    cushion: settings.cushion,
    available: inAccounts - newOnCards - settings.cushion,
    tfsa: sum(views.filter(({ account }) => account.type === 'tfsa').map(({ balance }) => balance)),
    owed: sum(views.map(({ card }) => card?.owed ?? 0)),
  };

  // --- Spending --------------------------------------------------------------
  const isSpending = (tx: Transaction): boolean => {
    const account = accountOf.get(tx.accountId);
    if (!account || tx.kind !== 'expense' || links.has(tx.id)) return false;
    // Card interest and fees join the old debt. They are paid through the monthly payment.
    if (account.type === 'card') return tx.merchant !== 'interest' && tx.merchant !== 'fee';
    return account.spendable;
  };
  const spentBetween = (from: ISODate, to: ISODate) => txs.filter((tx) => tx.date >= from && tx.date <= to && isSpending(tx));
  const thisWeek = spentBetween(weekStart, thisWeekEnd);
  const spent = Math.max(0, out(thisWeek));
  let uncounted = 0;
  for (const { account } of views) {
    if (account.type === 'cash') uncounted += sum(wallets.get(account.id)!.unknown.filter(({ date }) => date >= weekStart).map(({ cents }) => cents));
    if (account.type === 'card') {
      const swallowed = out(thisWeek.filter((tx) => tx.accountId === account.id && !isAfterBalance(account, tx)));
      const freshThen = Math.max(0, -account.balance - (account.carried ?? -account.balance));
      uncounted += Math.max(0, swallowed - freshThen);
    }
  }

  // --- Pay -------------------------------------------------------------------
  const pay = settings.mode === 'pay' ? settings.pay : undefined;
  const payAccount = (pay?.accountId && accountOf.get(pay.accountId)) || main;
  const payDates = pay ? occurrences(pay, maxDate(addDays(today, -6), settings.modeSince), addDays(today, FAR)) : [];
  const paid = new Set<ISODate>();
  for (const tx of txs.filter((income) => income.kind === 'income' && income.incomeType === 'pay' && diffDays(income.date, today) <= 10)) {
    const nearest = payDates.filter((date) => !paid.has(date) && Math.abs(diffDays(date, tx.date)) <= 3).sort((a, b) => Math.abs(diffDays(a, tx.date)) - Math.abs(diffDays(b, tx.date)))[0];
    if (nearest) paid.add(nearest);
  }
  const typedToday = payAccount?.balanceFrom === 'you' && payAccount.balanceDate === today;
  const coming: DatedMoney[] = payDates.filter((date) => !paid.has(date) && (date > today || (date === today && !typedToday))).map((date) => ({ date, cents: pay!.cents }));
  const missed = payDates.filter((date) => date <= today && !paid.has(date)).at(-1);
  const provenMissing = missed && payAccount?.balanceFrom === 'statement' && payAccount.balanceDate >= addDays(missed, LATE_DAYS);
  const payday = missed && !provenMissing ? { date: missed, cents: pay!.cents, typedAfter: payAccount?.balanceFrom === 'you' && payAccount.balanceDate >= missed } : null;

  // --- The week ----------------------------------------------------------------
  const until =
    settings.mode === 'pay'
      ? addDays(thisWeekEnd, (PAY_WEEKS - 1) * 7)
      : maxDate(weekEndOf(settings.target, settings.weekStartsOn), addDays(thisWeekEnd, (LEAST_WEEKS - 1) * 7));
  const upcoming = repeats.flatMap((repeat) =>
    occurrences(repeat, maxDate(repeat.anchor, addDays(today, 1)), addDays(today, FAR))
      .filter((due) => !paidOn(repeat, due))
      .map((due) => ({ repeat, due, cents: amountOf(repeat) })),
  );
  const toPay: DatedMoney[] = upcoming.map(({ due, cents }) => ({ date: due, cents }));

  let cap: Cents | null = null;
  let payTooLow = false;
  if (pay) {
    const usual = Math.floor(perWeek(pay.cents, pay.cadence) - sum(repeats.map((repeat) => perWeek(amountOf(repeat), repeat.cadence)))) - settings.weeklySavings;
    payTooLow = usual <= 0;
    if (!payTooLow) {
      // Going over in one week is paid back over the next four.
      let back = 0;
      for (let ago = 1; ago <= 4; ago++) {
        const from = addDays(weekStart, -7 * ago);
        if (from >= weekStartOf(settings.modeSince, settings.weekStartsOn)) back += Math.max(0, out(spentBetween(from, addDays(from, 6))) - usual);
      }
      cap = Math.max(0, usual - Math.ceil(back / 4));
    }
  }
  const saved = out(known.filter((tx) => tx.date >= weekStart && tx.cents < 0 && tx.kind === 'transfer' && !isOperation(tx.merchant) && accountOf.get(tx.accountId)?.spendable));
  const week = planWeek({
    today,
    weekStartsOn: settings.weekStartsOn,
    available: money.available,
    spent,
    uncounted: Math.min(spent, uncounted),
    bills: toPay,
    pay: coming,
    until,
    savings: pay && !payTooLow && settings.weeklySavings ? { weekly: settings.weeklySavings, done: saved } : undefined,
    cap,
  });

  // --- Learning from history -------------------------------------------------
  const batches = [...data.import.values()];
  const spans = new Map(
    accounts.filter(({ spendable, type }) => spendable || type === 'card').map(({ id }) => [id, knownSpans(id, batches, data.snapshot.values())] as const),
  );
  const walletKnown = (date: ISODate) => [...wallets.keys()].some((id) => spans.get(id)?.some((span) => span.from <= date && date <= span.to));
  const pace = weeklyPace({ txs, spans, today, counts: (tx) => isSpending(tx) || (tx.merchant === 'cash-out' && tx.cents < 0 && !walletKnown(tx.date)) });
  const lastsFor = (available: Cents) => (pace ? moneyLasts({ today, available, weekly: pace.weekly, bills: toPay, pay: coming }) : null);

  const missingSince = (repeat: Recurring): ISODate | null => {
    const payer = payerOf(repeat);
    if (!payer || repeat.merchant === 'card-payment') return null;
    const read = knownSpans(payer.id, batches, []);
    const last = read.at(-1)?.to;
    if (!last) return null;
    const seen = matchesOf.get(repeat.id)!.map(({ due }) => due).sort().at(-1) ?? '';
    const gone = occurrences(repeat, repeat.anchor, addDays(last, -6)).filter((due) => due > seen && read.some((span) => span.from <= due && due <= span.to));
    return gone.length >= (cadenceDays(repeat.cadence) > 45 ? 1 : 2) ? gone[0]! : null;
  };

  return {
    today,
    settings,
    accounts: views,
    txs,
    links,
    assumed,
    bills: [
      ...repeats.flatMap((repeat): Bill[] =>
        occurrences(repeat, maxDate(repeat.anchor, weekStart), today).map((due) => {
          const tx = paidOn(repeat, due);
          return tx ? { repeat, due, cents: -tx.cents, status: 'paid', tx } : { repeat, due, cents: amountOf(repeat), status: 'assumed' };
        }),
      ),
      ...upcoming.filter(({ due }) => due <= until).map((bill): Bill => ({ ...bill, status: 'due' })),
    ].sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : b.cents - a.cents)),
    repeats: repeats
      .map((repeat): RepeatView => {
        let next = nextOccurrence(repeat, maxDate(today, repeat.anchor));
        while (paidOn(repeat, next)) next = nextOccurrence(repeat, addDays(next, 1));
        return {
          repeat,
          cents: amountOf(repeat),
          next,
          yearly: yearlyTotal(amountOf(repeat), repeat.cadence),
          lastPaid: matchesOf.get(repeat.id)!.map(({ tx }) => tx).sort(newestFirst)[0] ?? null,
          missingSince: missingSince(repeat),
        };
      })
      .sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : b.cents - a.cents)),
    suggestions: findRepeats(txs, [...data.recurring.values()], links),
    money,
    week,
    until,
    payTooLow,
    payday,
    pace,
    lasts: lastsFor(money.available),
    lastsWithTfsa: money.tfsa > 0 ? lastsFor(money.available + money.tfsa) : null,
    budgets: [...data.budget.values()].map((budget) => budgetStatus(budget, all, today, settings.weekStartsOn)),
    usualMonth: (categoryId) => {
      const usual = weeklyPace({ txs, spans, today, counts: (tx) => tx.kind === 'expense' && tx.categoryId === categoryId });
      return usual && Math.round((usual.weekly * 52) / 12);
    },
  };
}
