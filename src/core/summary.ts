import type { Account, Id, Recurring, Settings, Transaction, VaultData } from '../data/model';
import { type Accrued, balanceOf, type CardState, followCard, followLoan, goalCash, goalSides, isAfterBalance, ownTransfers, paidByGoal, walletState } from './balances';
import { type BudgetStatus, budgetStatus } from './budgets';
import { addDays, diffDays, type ISODate, maxDate, minDate, weekEndOf, weekStartOf } from './dates';
import { type DebtPayment, interestFor, minimumOf, payOff, type Payoff, payPart } from './debt';
import { allWeeks, findMove, goalViews, type GoalView, needOf, readyOn } from './goals';
import { type Cents, sum } from './money';
import { knownSpans, type Lasts, moneyLasts, type Pace, weeklyPace } from './pace';
import { type Bill, findPayments, LATE_DAYS, openAccounts, payerIn, paymentBook, waitingIn } from './payments';
import { duesOf, findRepeats, firstDue, hasDates, isLastPayment, onDay, type RepeatSuggestion } from './repeats';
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
  /** The day it counts from. Later than `due` when your balance didn't have it yet. */
  date: ISODate;
  cents: Cents;
  /** You said it isn't out yet, so it isn't taken off your balance. */
  late: boolean;
}

export interface RepeatView {
  repeat: Recurring;
  /** What the next payment should be. */
  cents: Cents;
  /** Null when the debt it pays is gone. */
  next: ISODate | null;
  /** What it costs in the year ahead. */
  yearly: Cents;
  lastPaid: Transaction | null;
  /** It should have been on your statements since this day, but wasn't. */
  missingSince: ISODate | null;
  /** The last payment, and what it was for a date like that before. */
  latest: { tx: Transaction; due: ISODate; usual: Cents } | null;
}

/** A card with old debt, or a loan. */
export interface DebtView {
  account: Account;
  /** Always positive. The old debt only for a card: new purchases are already set aside. */
  owed: Cents;
  /** What the bank shows, new purchases included. */
  whole: Cents;
  /** Its payment, when you planned one. */
  repeat: Recurring | null;
  /** What you pay each time. The minimum of a card shrinks with the debt. */
  plan: { cents: Cents; minimum: boolean } | null;
  /** The first payment that isn't late. */
  next: DebtPayment | null;
  payoff: Payoff | null;
  /** Without a rate there is no telling when it ends. */
  needsRate: boolean;
  /** The same debt with this much more a week on it. Null when it has no end to begin with. */
  faster: (weekly: Cents) => Payoff | null;
  /** The bank asks for more than you planned, for this date. */
  raised: { due: ISODate; asked: Cents } | null;
}

/** Where a pay goes, or a week without one. The parts add up to the total. */
export interface Split {
  /** How many weeks it's for. */
  weeks: number;
  total: Cents;
  bills: Cents;
  goals: Cents;
  you: Cents;
  /** Left in the account, because this week is lower than usual. */
  stays: Cents;
  /** The pay is smaller than the bills. The rest comes from what you have. */
  short: boolean;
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
  /** Every date of every bill between two days, both included, and what happened to it. */
  billsBetween: (from: ISODate, to: ISODate) => Bill[];
  /** Pay that is still to come. */
  paydays: DatedMoney[];
  /** The first day anything is known about. */
  since: ISODate;
  repeats: RepeatView[];
  /** The highest rate first. */
  debts: DebtView[];
  suggestions: RepeatSuggestion[];
  /** The oldest first. */
  goals: GoalView[];
  /** A bank line that looks like this week's money for goals kept elsewhere. */
  found: { tx: Transaction; parts: { id: Id; cents: Cents }[] } | null;
  /** `goals` is what they hold in the accounts you spend from. `tfsa` leaves out the ones kept there. */
  money: { accounts: Cents; newOnCards: Cents; cushion: Cents; goals: Cents; available: Cents; tfsa: Cents; owed: Cents };
  week: WeekPlan;
  /** Last day of the plan. */
  until: ISODate;
  /** Pay doesn't even cover the bills, so the number shares out what you have. */
  payTooLow: boolean;
  split: Split;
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
const byDue = (a: Bill, b: Bill) => (a.due < b.due ? -1 : a.due > b.due ? 1 : b.cents - a.cents);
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
  const everyRepeat = [...data.recurring.values()].filter(hasDates);
  const repeats = everyRepeat.filter(({ status }) => status === 'confirmed');
  const { known, matches, planned, dueOf } = findPayments(accounts, txs, everyRepeat);
  const links = new Map(matches.map(({ tx, repeatId }) => [tx.id, repeatId]));
  const payerOf = payerIn(accounts);
  const batches = [...data.import.values()];
  const { paidOn, amountOf, past, statusOf, countsFrom } = paymentBook({ accounts, repeats: everyRepeat, matches, batches, payerOf, today });

  // Bills whose day has passed count as paid, until a statement or a new balance says otherwise.
  const oldest = accounts.reduce((date, { balanceDate }) => (balanceDate < date ? balanceDate : date), weekStart);
  // A bill that isn't out yet stays, however long ago it was due.
  const followedFrom = accounts.flatMap(waitingIn).map((key) => key.slice(key.lastIndexOf('|') + 1)).reduce(minDate, addDays(oldest, -LATE_DAYS));
  const passed: Bill[] = [];
  const assumed: Transaction[] = [];
  const unproven: Unproven[] = [];
  const loanPayments: (DatedMoney & { loan: Id; due: ISODate })[] = [];
  for (const { repeatId, due, tx } of matches) {
    const loan = accountOf.get(data.recurring.get(repeatId)!.debtId ?? '');
    if (loan?.type === 'loan' && isAfterBalance(loan, tx)) loanPayments.push({ loan: loan.id, due, date: tx.date, cents: -tx.cents });
  }
  const plannedPayments = new Map(planned);
  /** Whether a payment comes before the one for `due`, which counts from `until`. On that day itself, those for a later date come after it. */
  const isBefore = (date: ISODate, paidFor: ISODate | undefined, until: ISODate, due: ISODate) => date < until || (date === until && (!paidFor || paidFor <= due));
  /** A card's old debt or a loan on a day, with the interest that isn't in it yet. */
  const debtOn = (debt: Account, until: ISODate, due: ISODate = until): Accrued & { fresh?: Cents } => {
    if (debt.type === 'loan') {
      const paid = loanPayments.filter((one) => one.loan === debt.id && isBefore(one.date, one.due, until, due));
      return followLoan(debt, paid.sort((a, b) => (a.date < b.date ? -1 : 1)));
    }
    return followCard(debt, [...known, ...assumed].filter((tx) => isBefore(tx.date, dueOf.get(tx.id), until, due)), { plannedPayments });
  };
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
  /** What the statement asks for a date that counts from `until`, on top of the purchases you'll pay anyway and what was paid since it came. */
  const askedFor = ({ id, type, minPayment, dueDate }: Account, repeat: Recurring, due: ISODate, fresh = 0, until = due): Cents => {
    if (type !== 'card' || !minPayment || !dueDate || Math.abs(diffDays(due, dueDate)) > 15) return 0;
    const closed = batches.filter(({ accountId, to, download }) => !download && accountId === id && to < dueDate).map(({ to }) => to).sort().at(-1) ?? addDays(dueDate, -21);
    // One payment brings it: the last one before that day, or else the first one after it. Moving the next one doesn't change which one it was.
    const terms = onDay(repeat, due);
    const dates = occurrences(terms, [addDays(closed, 1), addDays(dueDate, -15)].reduce(maxDate, terms.anchor), addDays(dueDate, 15)).filter((date) => date > today || paidOn(repeat, date) || statusOf(repeat, date) !== 'missing');
    if (due !== (dates.filter((date) => date <= dueDate).at(-1) ?? dates[0])) return 0;
    // What came later was for another date, unless it's the rest of this one.
    const isRest = (tx: Transaction) => dueOf.get(tx.id) === due || (!dueOf.has(tx.id) && !!paidOn(repeat, due));
    const paidSince = sum(
      [...known, ...assumed]
        .filter((tx) => tx.accountId === id && tx.kind === 'transfer' && tx.cents > 0 && tx.date > closed && (isBefore(tx.date, dueOf.get(tx.id), until, due) || isRest(tx)))
        .map(({ cents }) => cents),
    );
    const waiting = sum(passed.filter((bill) => bill.repeat === repeat && bill.status === 'late' && bill.due !== due).map(({ cents }) => cents));
    return minPayment - paidSince - waiting - Math.max(0, fresh);
  };
  /** What is still asked for a date after a part of it was paid. Less than a dollar isn't worth another payment. */
  const restOf = (debt: Account, repeat: Recurring, due: ISODate, fresh?: Cents, until?: ISODate): Cents => {
    const { stopped } = onDay(repeat, due);
    const cents = paidOn(repeat, due) && !(stopped && due > stopped) ? askedFor(debt, repeat, due, fresh, until) : 0;
    return cents < 100 ? 0 : cents;
  };
  /** What went out on a date by the time you confirmed the debt. Its new balance doesn't change that. */
  const wentOut = ({ repeat, due, cents }: Bill, rest: boolean): Cents => repeat.settled?.find((one) => one.due === due && !!one.rest === rest)?.cents ?? (rest ? 0 : cents);
  for (const bill of everyRepeat.flatMap((repeat) => past(repeat, followedFrom)).sort((a, b) => (a.due < b.due ? -1 : 1))) {
    const { repeat, due } = bill;
    const payer = payerOf(onDay(repeat, due));
    const debt = repeat.debtId ? accountOf.get(repeat.debtId) : undefined;
    const date = countsFrom(bill);
    let { cents, status } = bill;
    // A paid one can have a rest that isn't.
    const rest = status === 'paid';
    if (rest) {
      passed.push(bill);
      status = statusOf(repeat, due);
      if (!debt || status === 'missing') continue;
    }
    if (debt && (status === 'late' || date > debt.balanceDate)) {
      // The last payment is only what is left, and after it there are none.
      const { bearing, accrued, since, fresh } = debtOn(debt, date, due);
      const waiting = sum(passed.filter((other) => other.repeat === repeat && other.status === 'late').map((other) => other.cents));
      const all = bearing && Math.max(0, bearing + Math.round(accrued + interestFor(bearing, debt.apr, Math.max(0, diffDays(since, date)))) - waiting);
      const usual = bill.shrinks ? minimumOf(all) : cents;
      const asked = rest ? restOf(debt, repeat, due, fresh, date) : Math.max(usual, askedFor(debt, repeat, due, fresh, date));
      cents = asked && payPart(all, asked);
      if (!cents) continue;
      const last = debt.type === 'loan' && !rest && cents !== usual && known.find((tx) => tx.accountId === payer?.id && !links.has(tx.id) && isLastPayment(repeat, due, tx, cents));
      if (last) {
        links.set(last.id, repeat.id);
        matches.push({ repeatId: repeat.id, due, tx: last });
        passed.push({ repeat, due, cents: -last.cents, status: 'paid', tx: last });
        if (isAfterBalance(debt, last)) loanPayments.push({ loan: debt.id, due, date: last.date, cents: -last.cents });
        continue;
      }
    } else if (debt && status === 'assumed') {
      cents = wentOut(bill, rest);
      if (!cents) continue;
    }
    passed.push({ repeat, due, cents, status });
    if (status !== 'assumed' && status !== 'late') continue;
    if (payer && (status === 'late' || date > payer.balanceDate)) {
      unproven.push({ key: `${repeat.id}|${due}`, accountId: payer.id, repeat, due, date, cents, late: status === 'late' });
      if (status === 'assumed') assume(bill, payer, date, -cents);
    }
    if (debt && status === 'assumed' && date > debt.balanceDate) {
      if (debt.type === 'loan') loanPayments.push({ loan: debt.id, due, date, cents });
      else {
        assume(bill, debt, date, cents);
        plannedPayments.set(assumed.at(-1)!.id, cents);
      }
    }
  }
  const all = [...known, ...goalSides(accounts, txs), ...assumed];
  const matchesOf = new Map(everyRepeat.map(({ id }) => [id, matches.filter((match) => match.repeatId === id)]));

  // --- Balances today --------------------------------------------------------
  const wallets = new Map(accounts.filter(({ type }) => type === 'cash').map((account) => [account.id, walletState(account, all)]));
  const views = accounts.map((account): AccountView => {
    const age = diffDays(account.balanceDate, today);
    if (account.type === 'loan') {
      const { bearing } = debtOn(account, today, '9999');
      return { account, balance: bearing && -bearing, estimated: loanPayments.some(({ loan }) => loan === account.id), age };
    }
    const estimated = all.some((tx) => tx.accountId === account.id && isAfterBalance(account, tx));
    if (account.type === 'card') {
      const { owed, carried, fresh } = followCard(account, all, { plannedPayments });
      const card: CardState = { owed, carried, fresh };
      return { account, balance: 0 - card.owed, estimated, card, age };
    }
    return { account, balance: wallets.get(account.id)?.balance ?? balanceOf(account, all), estimated, age };
  });
  const inAccounts = sum(views.filter(({ account }) => account.spendable).map(({ balance }) => balance));
  const newOnCards = sum(views.map(({ card }) => card?.fresh ?? 0));
  const goals = goalViews(data.goal.values(), accounts, txs, today, weekStart);
  // Bought with cash the app didn't know about: the goal's money left one of your accounts, and maybe it doesn't show yet.
  const { unseen, named } = goalCash([...wallets.values()].flatMap(({ unknown }) => unknown), accounts, txs);
  /** The part your goals paid isn't from your week. */
  const withoutGoals = (tx: Transaction): Transaction => {
    const paid = paidByGoal(tx) + (named.get(tx.id) ?? 0);
    return paid ? { ...tx, cents: tx.cents + paid } : tx;
  };
  const inGoals = sum(goals.map(({ here }) => here)) + unseen;
  const inTfsa = sum(goals.filter(({ goal, inside }) => !inside && accountOf.get(goal.accountId!)!.type === 'tfsa').map(({ holds, here }) => holds - here));
  const money = {
    accounts: inAccounts,
    newOnCards,
    cushion: settings.cushion,
    goals: inGoals,
    available: inAccounts - newOnCards - settings.cushion - inGoals,
    tfsa: Math.max(0, sum(views.filter(({ account }) => account.type === 'tfsa').map(({ balance }) => balance)) - inTfsa),
    owed: sum(views.map(({ card }) => card?.owed ?? 0)),
  };

  // --- Debts -----------------------------------------------------------------
  const late = passed.filter(({ status }) => status === 'late');
  const debtView = (account: Account): DebtView => {
    const repeat = repeats.find(({ debtId }) => debtId === account.id) ?? null;
    const { bearing, accrued, since } = debtOn(account, today, '9999');
    const card = views.find((view) => view.account.id === account.id)!.card;
    const owed = bearing && (card?.carried ?? bearing);
    const needsRate = account.apr === undefined;
    const whole = card?.owed ?? owed;
    if (!repeat || !bearing) return { account, owed, whole, repeat, plan: null, next: null, payoff: null, faster: () => null, needsRate, raised: null };
    const missed = late.filter((bill) => bill.repeat === repeat).map(({ cents }) => cents);
    let raised: DebtView['raised'] = null;
    const follow = (weekly: Cents) => {
      let more = 0;
      return payOff({
        owed: bearing,
        accrued,
        since,
        apr: account.apr,
        from: addDays(today, 1),
        now: missed,
        dues: (from, to) => duesOf(repeat, maxDate(firstDue(repeat), from), to).map(({ due }) => due).filter((due) => !paidOn(repeat, due) || restOf(account, repeat, due, card?.fresh)),
        amount: (due, all) => {
          // The bank's minimum shrinks with the debt. The one it printed goes first.
          const { from, anchor } = onDay(repeat, due);
          const planned = from === 'statement' && due > anchor ? minimumOf(all) : amountOf(repeat, due);
          if (paidOn(repeat, due)) return restOf(account, repeat, due, card?.fresh);
          const least = Math.min(all, askedFor(account, repeat, due, card?.fresh));
          if (least > planned) raised = { due, asked: account.minPayment! };
          const extra = Math.floor(diffDays(today, due) / 7) * weekly - more;
          more += extra;
          return Math.max(planned, least) + extra;
        },
      });
    };
    const payoff = follow(0);
    const faster = (weekly: Cents) => (payoff.ends ? follow(weekly) : null);
    const plan = { cents: amountOf(repeat), minimum: account.type === 'card' && repeat.from === 'statement' };
    return { account, owed, whole, repeat, plan, next: payoff.payments[missed.length] ?? null, payoff, faster, needsRate, raised };
  };
  const debts = accounts.filter(({ type }) => type === 'card' || type === 'loan').map(debtView);
  const debtFor = (repeat: Recurring) => debts.find((debt) => debt.repeat === repeat);
  /** The payments still to come for a debt, without the ones that are late. */
  const leftOf = ({ repeat, payoff }: DebtView) => payoff?.payments.slice(late.filter((bill) => bill.repeat === repeat).length) ?? [];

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
  const own = txs.map(withoutGoals);
  const spent = Math.max(0, out(thisWeek.map(withoutGoals)));
  let uncounted = 0;
  for (const { account } of views) {
    if (account.type === 'cash') uncounted += sum(wallets.get(account.id)!.unknown.filter(({ date }) => date >= weekStart).map(({ cents, byGoal }) => cents - byGoal));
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
  const upcoming = repeats.flatMap((repeat) => {
    const debt = debtFor(repeat);
    if (debt) return leftOf(debt).filter(({ date }) => date <= addDays(today, FAR)).map(({ date, cents }) => ({ repeat, due: date, cents }));
    return duesOf(repeat, maxDate(firstDue(repeat), addDays(today, 1)), addDays(today, FAR))
      .filter(({ due }) => !paidOn(repeat, due))
      .map(({ due }) => ({ repeat, due, cents: amountOf(repeat, due) }));
  });
  const billsBetween = (from: ISODate, to: ISODate): Bill[] => {
    const within = ({ due }: { due: ISODate }) => from <= due && due <= to;
    // What was really paid also shows for the time before you confirmed the bill.
    const proven = matches.filter(within).map(({ repeatId, due, tx }): Bill => ({ repeat: data.recurring.get(repeatId)!, due, cents: -tx.cents, status: 'paid', tx }));
    const before = everyRepeat
      .flatMap((repeat) => past(repeat, from, minDate(to, addDays(followedFrom, -1))))
      .map((bill): Bill => {
        const rest = bill.status === 'paid';
        const status = rest ? statusOf(bill.repeat, bill.due) : bill.status;
        return status === 'assumed' ? { ...bill, status, tx: undefined, cents: wentOut(bill, rest) } : bill;
      })
      .filter(({ cents }) => cents > 0);
    const ahead = upcoming.map((bill): Bill => ({ ...bill, status: 'due' }));
    return [...proven, ...[...before, ...passed].filter(({ status }) => status !== 'paid'), ...ahead].filter(within).sort(byDue);
  };
  const toPay: DatedMoney[] = [...late, ...upcoming].map(({ due, cents }) => ({ date: due, cents }));

  let cap: Cents | null = null;
  let payTooLow = false;
  /** What a week of bills costs on average. */
  let billsAWeek = 0;
  if (pay) {
    const share = (repeat: Recurring): number => {
      const debt = debtFor(repeat);
      if (!debt) return perWeek(amountOf(repeat), repeat.cadence);
      const left = leftOf(debt);
      // A debt that ends within the plan only takes what is left of it.
      return debt.payoff?.ends && debt.payoff.ends <= until ? sum(left.map(({ cents }) => cents)) / PAY_WEEKS : perWeek(left[0]?.cents ?? 0, repeat.cadence);
    };
    billsAWeek = sum(repeats.map(share));
    const usual = Math.floor(perWeek(pay.cents, pay.cadence) - billsAWeek);
    payTooLow = usual <= 0;
    if (!payTooLow) {
      // Going over in one week is paid back over the next four.
      let back = 0;
      for (let ago = 1; ago <= 4; ago++) {
        const from = addDays(weekStart, -7 * ago);
        const put = sum(goals.flatMap(({ goal }) => (goal.puts ?? []).filter(({ week }) => week === from).map(({ cents }) => cents)));
        if (from >= weekStartOf(settings.modeSince, settings.weekStartsOn)) back += Math.max(0, out(spentBetween(from, addDays(from, 6)).map(withoutGoals)) - (usual - put));
      }
      cap = Math.max(0, usual - Math.ceil(back / 4));
    }
  }
  const needs = goals.map(needOf);
  const week = planWeek({
    today,
    weekStartsOn: settings.weekStartsOn,
    available: money.available,
    spent,
    uncounted: Math.min(spent, uncounted),
    bills: toPay,
    pay: coming,
    until,
    goals: needs,
    held: inGoals,
    cap,
  });
  const shares = allWeeks(needs, weekStart, week.rooms);
  for (const [i, view] of goals.entries()) {
    view.week = week.goals.get(view.goal.id) ?? 0;
    view.wants = allWeeks([{ ...needs[i]!, answered: false }], weekStart)[0]!.get(view.goal.id) ?? 0;
    view.ready = readyOn(needs[i]!, weekStart, shares);
  }
  /** What the goals get in each week from this one on, with what is already put away. */
  const toGoals = shares.map((got, i) => sum([...got.values()]) + (i ? 0 : sum(goals.map(({ put }) => put))));
  const toPutAway: DatedMoney[] = shares.map((got, i) => ({ date: maxDate(today, addDays(weekStart, 7 * i)), cents: sum([...got.values()]) }));

  const split = ((): Split => {
    if (!pay) {
      const weeks = Math.round((diffDays(weekStart, until) + 1) / 7);
      const bills = Math.ceil(sum(toPay.filter(({ date }) => date <= until).map(({ cents }) => cents)) / weeks);
      const [toGoal, you] = [toGoals[0]!, week.allowance];
      return { weeks: 1, total: bills + toGoal + you, bills, goals: toGoal, you, stays: 0, short: false };
    }
    const total = pay.cents;
    const weeks = total / perWeek(total, pay.cadence);
    const cost = billsAWeek * weeks;
    const room = Math.max(0, Math.floor(total - cost));
    const whole = Math.floor(weeks);
    const toGoal = payTooLow ? 0 : Math.min(room, Math.round(sum(toGoals.slice(0, whole)) + (weeks - whole) * toGoals[whole]!));
    const you = payTooLow ? 0 : Math.min(room - toGoal, Math.floor(week.allowance + (weeks - 1) * Math.min(week.allowance, week.next ?? Infinity)));
    // Less than a dollar is only the rounding, and it goes with the bills.
    const rest = Math.floor(total - cost) - toGoal - you;
    const stays = payTooLow || rest < 100 ? 0 : rest;
    return { weeks, total, bills: total - toGoal - you - stays, goals: toGoal, you, stays, short: payTooLow };
  })();

  // --- Learning from history -------------------------------------------------
  const spans = new Map(
    accounts.filter(({ spendable, type }) => spendable || type === 'card').map(({ id }) => [id, knownSpans(id, batches, data.snapshot.values())] as const),
  );
  const walletKnown = (date: ISODate) => [...wallets.keys()].some((id) => spans.get(id)?.some((span) => span.from <= date && date <= span.to));
  const pace = weeklyPace({ txs: own, spans, today, counts: (tx) => isSpending(tx) || (tx.merchant === 'cash-out' && tx.cents < 0 && !walletKnown(tx.date)) });
  const lastsFor = (available: Cents) => (pace ? moneyLasts({ today, available, weekly: pace.weekly, bills: [...toPay, ...toPutAway], pay: coming }) : null);

  const missingSince = (repeat: Recurring): ISODate | null => {
    const payer = payerOf(repeat);
    if (!payer || repeat.merchant === 'card-payment' || debtFor(repeat)?.owed === 0) return null;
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
    ].sort(byDue),
    billsBetween,
    paydays: coming,
    since: [...txs.map(({ date }) => date), ...batches.map(({ from }) => from)].reduce(minDate, today),
    repeats: repeats
      .map((repeat): RepeatView => {
        const last = [...matchesOf.get(repeat.id)!].sort((a, b) => newestFirst(a.tx, b.tx))[0];
        const lastPaid = last?.tx ?? null;
        const latest = last ? { tx: last.tx, due: last.due, usual: amountOf(repeat, last.due) } : null;
        const debt = debtFor(repeat);
        if (debt) {
          const left = debt.payoff?.payments ?? [];
          const yearly = sum(left.filter(({ date }) => date <= addDays(today, 365)).map(({ cents }) => cents));
          return { repeat, cents: left[0]?.cents ?? 0, next: left[0]?.date ?? null, yearly, lastPaid, latest, missingSince: missingSince(repeat) };
        }
        let next = nextOccurrence(repeat, maxDate(today, repeat.anchor));
        while (paidOn(repeat, next)) next = nextOccurrence(repeat, addDays(next, 1));
        return { repeat, cents: amountOf(repeat), next, yearly: yearlyTotal(amountOf(repeat), repeat.cadence), lastPaid, latest, missingSince: missingSince(repeat) };
      })
      .sort((a, b) => (a.next === b.next ? b.cents - a.cents : (a.next ?? '9') < (b.next ?? '9') ? -1 : 1)),
    debts: debts.filter(({ owed }) => owed > 0).sort((a, b) => (b.account.apr ?? 0) - (a.account.apr ?? 0) || b.owed - a.owed),
    suggestions: findRepeats(txs, [...data.recurring.values()], links),
    goals,
    found: findMove(goals, (back) => allWeeks(needs, weekStart, week.rooms.map((room) => room + back))[0]!, txs, (tx) => tx.date >= weekStart && !!accountOf.get(tx.accountId)?.spendable && !links.has(tx.id) && !settings.snoozed[`goal:${tx.id}`]),
    money,
    week,
    until,
    payTooLow,
    split,
    payday,
    pace,
    lasts: lastsFor(money.available),
    lastsWithTfsa: money.tfsa > 0 ? lastsFor(money.available + money.tfsa) : null,
    budgets: [...data.budget.values()].map((budget) => budgetStatus(budget, all.map(withoutGoals), today, settings.weekStartsOn)),
    usualMonth: (categoryId) => {
      const usual = weeklyPace({ txs: own, spans, today, counts: (tx) => tx.kind === 'expense' && tx.categoryId === categoryId });
      return usual && Math.round((usual.weekly * 52) / 12);
    },
  };
}
