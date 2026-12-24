import type { Account, Id, Recurring, Settings, Transaction, VaultData } from '../data/model';
import { balanceOf, type CardState, cardState, isAfterBalance, loanNow, ownTransfers, walletState } from './balances';
import { type BudgetStatus, budgetStatus } from './budgets';
import { addDays, diffDays, type ISODate, maxDate, weekEndOf, weekStartOf } from './dates';
import { isOperation } from './merchants';
import { type Cents, sum } from './money';
import { knownSpans, type Lasts, moneyLasts, type Pace, weeklyPace } from './pace';
import { type Bill, findPayments, firstDue, LATE_DAYS, openAccounts, payerIn, paymentBook } from './payments';
import { duesOf, findRepeats, type RepeatSuggestion } from './repeats';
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

export type { Bill };

/** A bill your last known balance neither proves nor rules out. */
export interface Unproven {
  /** `repeat|date` */
  key: string;
  accountId: Id;
  repeat: Recurring;
  due: ISODate;
  cents: Cents;
  /** You said it isn't out yet, so it isn't taken off your balance. */
  late: boolean;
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
  /** Bills that should be out of your accounts by now. Whether they are is asked when you type a balance. */
  unproven: Unproven[];
  /** This week's bills and the ones after, by date, until the plan ends. Older ones only when they still have to be paid. */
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
const newestFirst = (a: Transaction, b: Transaction) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt);
const out = (txs: readonly Transaction[]): Cents => -sum(txs.map((tx) => tx.cents));

export function summarize(data: VaultData, today: ISODate): Summary {
  const settings = data.settings.get('settings') ?? freshSettings(today);
  const accounts = openAccounts(data.account.values());
  const accountOf = new Map(accounts.map((account) => [account.id, account]));
  const weekStart = weekStartOf(today, settings.weekStartsOn);
  const thisWeekEnd = addDays(weekStart, 6);

  // --- What happened ---------------------------------------------------------
  const stored = [...data.transaction.values()];
  const moved = ownTransfers(accounts, stored);
  const txs = stored
    .map((tx): Transaction => (moved.has(tx.id) ? { ...tx, kind: 'transfer', merchant: tx.cents < 0 ? 'transfer-out' : 'transfer-in', unsure: undefined } : tx))
    .sort(newestFirst);

  // --- Bills -----------------------------------------------------------------
  const repeats = [...data.recurring.values()].filter((repeat) => repeat.status === 'confirmed');
  const { known, matches, planned } = findPayments(accounts, txs, repeats);
  const links = new Map(matches.map(({ tx, repeatId }) => [tx.id, repeatId]));
  const matchesOf = new Map(repeats.map(({ id }) => [id, matches.filter((match) => match.repeatId === id)]));
  const payerOf = payerIn(accounts);
  const batches = [...data.import.values()];
  const { paidOn, amountOf, past, countsFrom } = paymentBook({ accounts, repeats, matches, batches, payerOf, today });

  // Bills whose day has passed count as paid, until a statement or a new balance says otherwise.
  const oldest = accounts.reduce((date, { balanceDate }) => (balanceDate < date ? balanceDate : date), weekStart);
  const passed = repeats.flatMap((repeat) => past(repeat, addDays(oldest, -LATE_DAYS)));
  const assumed: Transaction[] = [];
  const unproven: Unproven[] = [];
  const loanPayments: (DatedMoney & { loan: Id })[] = [];
  const assume = ({ repeat, due }: Bill, account: Account, date: ISODate, cents: Cents) =>
    assumed.push({
      id: `${repeat.id}|${due}|${account.id}`,
      accountId: account.id,
      date,
      cents,
      kind: repeat.debtId && accountOf.get(repeat.debtId)?.type === 'card' ? 'transfer' : 'expense',
      name: repeat.name,
      merchant: repeat.merchant ?? 'bill',
      categoryId: repeat.categoryId,
      categoryBy: 'auto',
      source: 'statement',
      createdAt: 0,
    });
  for (const bill of passed) {
    const { repeat, due, cents, status } = bill;
    const payer = payerOf(repeat);
    const debt = repeat.debtId ? accountOf.get(repeat.debtId) : undefined;
    if (status !== 'assumed' && status !== 'late') continue;
    const date = countsFrom(bill);
    if (payer && (status === 'late' || date > payer.balanceDate)) {
      unproven.push({ key: `${repeat.id}|${due}`, accountId: payer.id, repeat, due, cents, late: status === 'late' });
      if (status === 'assumed') assume(bill, payer, date, -cents);
    }
    if (debt && status === 'assumed' && date > debt.balanceDate) {
      if (debt.type === 'loan') loanPayments.push({ loan: debt.id, date, cents });
      else assume(bill, debt, date, cents);
    }
  }
  for (const { repeatId, tx } of matches) {
    const loan = accountOf.get(data.recurring.get(repeatId)!.debtId ?? '');
    if (loan?.type === 'loan' && tx.date > loan.balanceDate) loanPayments.push({ loan: loan.id, date: tx.date, cents: -tx.cents });
  }
  const plannedPayments = new Map([...planned, ...assumed.filter(({ cents }) => cents > 0).map(({ id, cents }) => [id, cents] as const)]);
  const all = [...known, ...assumed];

  // --- Balances today --------------------------------------------------------
  const wallets = new Map(accounts.filter(({ type }) => type === 'cash').map((account) => [account.id, walletState(account, all)]));
  const views = accounts.map((account): AccountView => {
    const age = diffDays(account.balanceDate, today);
    if (account.type === 'loan') {
      const payments = loanPayments.filter(({ loan }) => loan === account.id).sort((a, b) => (a.date < b.date ? -1 : 1));
      return { account, balance: loanNow(account, payments), estimated: payments.length > 0, age };
    }
    const estimated = all.some((tx) => tx.accountId === account.id && isAfterBalance(account, tx));
    if (account.type === 'card') {
      const card = cardState(account, all, { plannedPayments });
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
  const payAccount = payerOf(pay ?? {});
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
    duesOf(repeat, maxDate(firstDue(repeat), addDays(today, 1)), addDays(today, FAR))
      .filter(({ due }) => !paidOn(repeat, due))
      .map(({ due }) => ({ repeat, due, cents: amountOf(repeat) })),
  );
  const late = passed.filter(({ status }) => status === 'late');
  const toPay: DatedMoney[] = [...late, ...upcoming].map(({ due, cents }) => ({ date: due, cents }));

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
    unproven,
    bills: [
      ...passed.filter(({ due, status }) => due >= weekStart || status === 'late'),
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
